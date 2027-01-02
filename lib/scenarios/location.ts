/**
 * Scenario Location — the one answer to "where does this scenario live, and
 * how do I read and write there".
 *
 * A location is one owner's `Scenarios/` folder: a character's vault, a
 * project's official store, a group's official store, or Quilltap General.
 * Routes, the chat-side resolver, the instance-wide lister and the startup
 * heals all address a scenario through this; nobody switches on scope to pick
 * a reader or a writer, and a `ScenarioRef` (`{ mountPointId, path }`) is the
 * one pointer that names a scenario anywhere.
 *
 * Provisioning is opt-in: `ensure: true` creates a project/group store and its
 * `Scenarios/` folder when missing, and is for callers about to write. A read
 * probe passes nothing and gets null for a store that doesn't exist yet.
 *
 * The character tier is different on disk (a `# Heading` title, ids hashed
 * from the file path, the default in `characters.defaultScenarioId`) and the
 * vault overlay re-projects the whole `character.scenarios` array over the
 * folder on every write, deleting any file it did not write. So the character
 * location reads the folder directly but writes only through the characters
 * repository, which keeps the vault projection the single writer.
 *
 * Archived characters are tombstones: they resolve and classify as null, so a
 * pruned vault is never browsed, plucked from, or written through here.
 *
 * Server-only.
 *
 * @module lib/scenarios/location
 */

import { z } from 'zod';
import { isInvalidRowError } from '@/lib/database/repository-errors';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { DomainError } from '@/lib/domain-error';
import { logger } from '@/lib/logger';
import { classifyMountOrThrow, resolveOwnerStore } from '@/lib/mount-index/reach';
import {
  deleteDatabaseDocument,
  editDatabaseDocument,
  moveDatabaseDocument,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { isNameTakenError } from '@/lib/mount-index/database-store-error';
import { sanitizeFileName } from '@/lib/mount-index/character-vault';
import { afterSaving } from '@/lib/mount-index/save-each';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import { isNameTakenInStore } from '@/lib/mount-index/vault-projection';
import {
  SCENARIOS_FOLDER,
  buildScenarioFileContent,
  buildScenarioList,
  createScenarioSchema,
  parseScenarioDoc,
  patchScenarioText,
  resolveScenarioPath,
  guardScenarioDefault,
  scenarioBodyOf,
  setScenarioDefaultInFolder,
  type ListScenariosResult,
  type ParsedScenario,
  type UpdateScenarioInput,
} from '@/lib/mount-index/scenarios-common';
import { parseScenarioFile, parseScenarioFilesByPath } from '@/lib/characters/vault/parsers';
import type {
  DocMountDocumentWithLink as DocMountDocument,
} from '@/lib/database/repositories/doc-mount-documents.repository';
import type { RepositoryContainer } from '@/lib/repositories/factory';

export const ScenarioScopeSchema = z.enum(['character', 'project', 'group', 'general']);
export type ScenarioScope = z.infer<typeof ScenarioScopeSchema>;

/** The universal pointer to one scenario file (schema in `chat.types`, client-safe). */
export { ScenarioRefSchema, type ScenarioRef } from '@/lib/schemas/chat.types';
import type { ScenarioRef } from '@/lib/schemas/chat.types';

export type CreateScenarioInput = z.infer<typeof createScenarioSchema>;

/** Display name of General as an owner. */
export const GENERAL_OWNER_NAME = 'Quilltap General';

/** A create or rename would land on a file or a folder that already exists. */
export class ScenarioConflictError extends DomainError {
  constructor(public readonly filename: string) {
    super(`A scenario named "${filename}" already exists`, { status: 400, code: null });
    this.name = 'ScenarioConflictError';
  }
}

/** The scenario named by a path is not in this location. */
export class ScenarioNotFoundError extends DomainError {
  constructor(public readonly path: string) {
    super('Scenario not found', { status: 404, code: null });
    this.name = 'ScenarioNotFoundError';
    // The path is for the log.
    this.message = `Scenario not found: ${path}`;
  }
}

/** A filename that sanitises to nothing. */
export class ScenarioFilenameError extends DomainError {
  constructor(message: string) {
    super(message, { status: 400, code: null });
    this.name = 'ScenarioFilenameError';
  }
}

/** The scopes whose scenarios are plain files this module writes: General, projects, groups. */
export type StoreScenarioScope = Exclude<ScenarioScope, 'character'>;

/**
 * One owner's `Scenarios/` folder, for reading. Every scope has one. Writes
 * live on {@link StoreScenarioLocation}: the character tier is written through
 * the characters repository (its vault projection is the single writer), so
 * its location is read-only.
 */
export interface ScenarioLocation {
  scope: ScenarioScope;
  /** Owner id; null for General. */
  id: string | null;
  mountPointId: string;
  /** Display name of the owner: character name, project name, group name, 'Quilltap General'. */
  ownerName: string;
  list(opts?: { includeArchived?: boolean }): Promise<ListScenariosResult>;
  /** One scenario, archived included; `isDefault` reflects only the file (or column) itself. */
  read(path: string): Promise<ParsedScenario | null>;
  /** Parse one of this folder's documents with the scope's parser. */
  parse(doc: DocMountDocument, defaultScenarioId?: string | null): ParsedScenario | null;
}

/** A file-backed owner's folder — General, a project, a group — with its writes. */
export interface StoreScenarioLocation extends ScenarioLocation {
  scope: StoreScenarioScope;
  create(input: CreateScenarioInput): Promise<ParsedScenario>;
  /** Change what `patch` names, in the file as it is when it is written. */
  update(path: string, patch: UpdateScenarioInput): Promise<ParsedScenario>;
  rename(path: string, filename: string): Promise<ParsedScenario>;
  delete(path: string): Promise<void>;
}

export interface ResolveScenarioLocationOptions {
  /** Provision a missing project/group store and the `Scenarios/` folder. For writers. */
  ensure?: boolean;
}

/** The slice of a raw character row a character location is built from. */
type CharacterRow = {
  id: string;
  name: string;
  archivedAt?: string | null;
  characterDocumentMountPointId?: string | null;
  defaultScenarioId?: string | null;
};

/** A raw character row that may carry scenarios: live, with a vault. */
function usableCharacter(character: CharacterRow | null): (CharacterRow & { characterDocumentMountPointId: string }) | null {
  if (!character || character.archivedAt) return null;
  if (!character.characterDocumentMountPointId) return null;
  return character as CharacterRow & { characterDocumentMountPointId: string };
}

/**
 * Parse a document from any owner's `Scenarios/` folder with that scope's
 * parser. The character tier's default is a column, so its caller passes the
 * character's `defaultScenarioId`.
 */
export function parseScenarioForScope(
  scope: ScenarioScope,
  doc: DocMountDocument,
  options: { characterId?: string; defaultScenarioId?: string | null } = {},
): ParsedScenario | null {
  if (scope !== 'character') return parseScenarioDoc(doc);

  const parsed = parseScenarioFile(doc, options.characterId ?? '');
  if (!parsed) return null;
  const isDefault = !!options.defaultScenarioId && parsed.id === options.defaultScenarioId;
  return {
    id: parsed.id,
    path: doc.relativePath,
    filename: doc.fileName.replace(/\.md$/i, ''),
    name: parsed.title,
    ...(parsed.description !== undefined && { description: parsed.description }),
    isDefault,
    rawIsDefault: isDefault,
    archived: parsed.archived === true,
    body: parsed.content,
    lastModified: doc.lastModified,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Normalise a path into `Scenarios/<file>.md`, or explain why not. */
export function normalizeScenarioPath(
  path: string,
): { ok: true; path: string } | { ok: false; error: string } {
  return resolveScenarioPath(path, SCENARIOS_FOLDER);
}

function requirePath(path: string): string {
  const resolved = normalizeScenarioPath(path);
  if (!resolved.ok) throw new ScenarioNotFoundError(path);
  return resolved.path;
}

function cleanFilename(filename: string, emptyMessage: string): string {
  const cleaned = sanitizeFileName(filename).replace(/\.md$/i, '');
  if (!cleaned) throw new ScenarioFilenameError(emptyMessage);
  return cleaned;
}

// ============================================================================
// Store tiers — General, project, group
// ============================================================================

function storeLocation(
  scope: StoreScenarioScope,
  id: string | null,
  mountPointId: string,
  ownerName: string,
  repos: RepositoryContainer,
): StoreScenarioLocation {
  const findDoc = (path: string) => repos.docMountDocuments.findByMountPointAndPath(mountPointId, path);
  // Any file holds its name, whatever its content: an upload kept whole as a
  // blob is no document, and a write to its path would replace it (#960). A
  // folder holds its name too: one path is not both.
  const isNameTaken = async (path: string): Promise<boolean> => {
    const taken = await isNameTakenInStore(mountPointId, path, repos);
    if (taken) logger.debug('[ScenarioLocation] Scenario name is taken', { scope, id, mountPointId, path });
    return taken;
  };

  const list: ScenarioLocation['list'] = async (opts = {}) => {
    const docs = await repos.docMountDocuments.findManyByMountPointsInFolder(
      [mountPointId],
      SCENARIOS_FOLDER,
      '.md',
    );
    return buildScenarioList(docs, parseScenarioDoc, opts, { scope, id, mountPointId });
  };

  const read: ScenarioLocation['read'] = async (path) => {
    const doc = await findDoc(requirePath(path));
    return doc ? parseScenarioDoc(doc) : null;
  };

  /** Demote the old default of a scenario that has just been saved as the new one. `saved` is what the save wrote. */
  const makeDefault = (path: string, saved: readonly string[]): Promise<void> =>
    setScenarioDefaultInFolder(mountPointId, path, SCENARIOS_FOLDER)
      .catch((error: unknown) => { throw afterSaving(error, saved); });

  return {
    scope,
    id,
    mountPointId,
    ownerName,
    list,
    read,
    async create(input) {
      const cleaned = cleanFilename(input.filename, 'Filename cannot be empty after sanitisation');
      const path = `${SCENARIOS_FOLDER}/${cleaned}.md`;
      if (await isNameTaken(path)) throw new ScenarioConflictError(cleaned);
      const content = buildScenarioFileContent({
        // A new scenario gets its id now, so it never changes (D5).
        id: crypto.randomUUID(),
        name: input.name,
        description: input.description,
        isDefault: input.isDefault,
        archived: input.archived,
        body: input.body,
      });
      // One that is to be the default is saved with the old default's change, or not at all.
      if (input.isDefault === true) await guardScenarioDefault(mountPointId, { relativePath: path, content }, SCENARIOS_FOLDER);
      try {
        await writeDatabaseDocument(mountPointId, path, content, undefined, { createOnly: true });
      } catch (error) {
        if (!isNameTakenError(error)) throw error;
        logger.debug('[ScenarioLocation] Scenario name was taken before it was written', { scope, id, mountPointId, path });
        throw new ScenarioConflictError(cleaned);
      }
      if (input.isDefault === true) await makeDefault(path, [path]);
      logger.debug('[ScenarioLocation] Created scenario', { scope, id, mountPointId, path });
      const created = await read(path);
      if (!created) throw new ScenarioNotFoundError(path);
      return created;
    },
    async update(path, patch) {
      const resolved = requirePath(path);
      const existing = await findDoc(resolved);
      if (!existing) throw new ScenarioNotFoundError(resolved);
      // Asked of the text that is replaced, so that a block somebody has just broken
      // is refused, and a file with no text stays what it is to every reader: no scenario.
      const change = ({ text }: { text: string }): string | null => {
        // `existing` has the path as the store spells it, which an id can be made from.
        const next = patchScenarioText(text, patch, existing);
        if (!scenarioBodyOf(next ?? text)) throw new ScenarioNotFoundError(resolved);
        return next;
      };
      if (patch.isDefault === true) {
        // Saved with the old default's change, or not at all.
        const content = change({ text: existing.content }) ?? existing.content;
        await guardScenarioDefault(mountPointId, { relativePath: resolved, content }, SCENARIOS_FOLDER);
      }
      const { outcome } = await editDatabaseDocument(mountPointId, resolved, change);
      if (outcome === 'absent') throw new ScenarioNotFoundError(resolved);
      if (patch.isDefault === true) await makeDefault(resolved, outcome === 'written' ? [resolved] : []);
      logger.debug('[ScenarioLocation] Updated scenario', { scope, id, mountPointId, path: resolved });
      const updated = await read(resolved);
      if (!updated) throw new ScenarioNotFoundError(resolved);
      return updated;
    },
    async rename(path, filename) {
      const resolved = requirePath(path);
      const cleaned = cleanFilename(filename, 'newFilename cannot be empty after sanitisation');
      const newPath = `${SCENARIOS_FOLDER}/${cleaned}.md`;
      if (newPath !== resolved) {
        if (!(await findDoc(resolved))) throw new ScenarioNotFoundError(resolved);
        // The store looks paths up NOCASE, so on a case-only rename the probe
        // would find the very file being renamed and call it a conflict (#938).
        const caseOnly = sameStorePath(resolved, newPath);
        if (!caseOnly && (await isNameTaken(newPath))) throw new ScenarioConflictError(cleaned);
        await moveDatabaseDocument(mountPointId, resolved, newPath);
        // Loaded here, as for a delete below. Best-effort: the rename has landed.
        const { sweepChatDocumentsAfterMove } = await import('@/lib/documents/core');
        await sweepChatDocumentsAfterMove({
          scope: 'document_store',
          mountPoint: mountPointId,
          mountPointId,
          oldFilePath: resolved,
          newFilePath: newPath,
        });
        logger.debug('[ScenarioLocation] Renamed scenario', {
          scope,
          id,
          mountPointId,
          from: resolved,
          to: newPath,
          caseOnly,
        });
      }
      const renamed = await read(newPath);
      if (!renamed) throw new ScenarioNotFoundError(newPath);
      return renamed;
    },
    async delete(path) {
      const resolved = requirePath(path);
      // Loaded here: the document core reaches back to this module's callers.
      const { deleteClosingDocuments } = await import('@/lib/documents/core');
      const deleted = await deleteClosingDocuments({ mountPointId, relativePath: resolved }, () => deleteDatabaseDocument(mountPointId, resolved));
      if (!deleted) throw new ScenarioNotFoundError(resolved);
      logger.debug('[ScenarioLocation] Deleted scenario', { scope, id, mountPointId, path: resolved });
    },
    parse(doc) {
      return parseScenarioDoc(doc);
    },
  };
}

// ============================================================================
// Character tier — read-only; writes go through the characters repository
// ============================================================================

function characterLocation(
  character: CharacterRow,
  mountPointId: string,
  repos: RepositoryContainer,
): ScenarioLocation {
  const characterId = character.id;
  // The character's default is a column on the row this location was built
  // from; nothing writes through a character location, so that copy holds.
  const defaultScenarioId = character.defaultScenarioId ?? null;
  const parse = (doc: DocMountDocument, defaultId: string | null = defaultScenarioId) =>
    parseScenarioForScope('character', doc, { characterId, defaultScenarioId: defaultId });

  // Two vault files may claim one frontmatter id. The hydrated character
  // separates them (`parseScenarioFilesByPath`: in path order the first keeps
  // the id, each later one takes its path-derived id), so the location reads
  // the whole folder and applies the same separation; parsing a file alone
  // would show two scenarios with one id and disagree with the character.
  const folderDocs = () =>
    repos.docMountDocuments.findManyByMountPointsInFolder([mountPointId], SCENARIOS_FOLDER, '.md');
  const separatedIds = (docs: readonly DocMountDocument[]): Map<string, string> =>
    new Map(parseScenarioFilesByPath(docs, characterId).map((entry) => [entry.relativePath, entry.item.id]));
  const parseSeparated = (doc: DocMountDocument, ids: Map<string, string>): ParsedScenario | null => {
    const scenario = parse(doc);
    const id = ids.get(doc.relativePath);
    if (!scenario || id === undefined || id === scenario.id) return scenario;
    logger.debug('[ScenarioLocation] Character scenario shares an id with an earlier file; using its own', {
      characterId,
      path: doc.relativePath,
      claimedId: scenario.id,
      id,
    });
    const isDefault = !!defaultScenarioId && id === defaultScenarioId;
    return { ...scenario, id, isDefault, rawIsDefault: isDefault };
  };

  return {
    scope: 'character',
    id: characterId,
    mountPointId,
    ownerName: character.name,
    async list(opts = {}) {
      const docs = await folderDocs();
      const ids = separatedIds(docs);
      return buildScenarioList(docs, (doc) => parseSeparated(doc, ids), opts, {
        scope: 'character',
        id: characterId,
        mountPointId,
      });
    },
    async read(path) {
      const doc = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, requirePath(path));
      if (!doc) return null;
      return parseSeparated(doc, separatedIds(await folderDocs()));
    },
    parse,
  };
}

// ============================================================================
// Resolution
// ============================================================================

/**
 * Resolve `{ scope, id }` to a location, or null when the owner is missing
 * (or, for a character, not `userId`'s, archived, or vaultless), when a
 * non-General scope arrives without an id, or when the backing store doesn't
 * exist and `ensure` is off (or can't be provisioned).
 */
export async function resolveScenarioLocation(
  scope: StoreScenarioScope,
  id: string | null | undefined,
  repos: RepositoryContainer,
  opts?: ResolveScenarioLocationOptions,
): Promise<StoreScenarioLocation | null>;
export async function resolveScenarioLocation(
  scope: ScenarioScope,
  id: string | null | undefined,
  repos: RepositoryContainer,
  opts?: ResolveScenarioLocationOptions,
): Promise<ScenarioLocation | null>;
export async function resolveScenarioLocation(
  scope: ScenarioScope,
  id: string | null | undefined,
  repos: RepositoryContainer,
  opts: ResolveScenarioLocationOptions = {},
): Promise<ScenarioLocation | null> {
  const ensure = opts.ensure === true;
  const location = await resolve(scope, id ?? null, repos, ensure);
  logger.debug('[ScenarioLocation] Resolved scenario location', {
    scope,
    id: id ?? null,
    ensure,
    found: location !== null,
    mountPointId: location?.mountPointId ?? null,
    context: 'scenarios',
  });
  return location;
}

async function resolve(
  scope: ScenarioScope,
  id: string | null,
  repos: RepositoryContainer,
  ensure: boolean,
): Promise<ScenarioLocation | null> {
  // An `ensure: true` caller is a writer about to write, or a startup heal, so
  // a folder failure is theirs to see: it is rethrown, not swallowed.
  const store = await resolveOwnerStore(scope, id, repos, {
    ensure: ensure ? { folder: SCENARIOS_FOLDER, onFolderFailure: 'throw' } : undefined,
    archived: 'refuse',
    context: 'scenarios',
  });
  if (!store) return null;
  if (store.scope === 'character') {
    const character = store.character as CharacterRow;
    return characterLocation(character, store.mountPointId, repos);
  }
  if (store.scope === 'general') {
    return storeLocation('general', null, store.mountPointId, GENERAL_OWNER_NAME, repos);
  }
  const name = store.owner.name || (store.scope === 'project' ? 'Project' : 'Group');
  return storeLocation(store.scope, store.owner.id, store.mountPointId, name, repos);
}

/**
 * Which owner a mount belongs to, or null when it is none of the four kinds.
 * A filter over the shared `classifyMountOrThrow`: the vault of an archived character
 * holds no scenarios for this caller, unless another has it who is not.
 *
 * @throws RepositoryReadError when whose store it is cannot be read
 */
async function classify(mountPointId: string): Promise<{ scope: ScenarioScope; id: string | null } | null> {
  const owner = await classifyMountOrThrow(mountPointId);
  if (!owner) return null;
  if (owner.archived) {
    logger.debug('[ScenarioLocation] Mount belongs to an unavailable character', { mountPointId, characterId: owner.ownerId, archived: true });
    return null;
  }
  return { scope: owner.scope, id: owner.ownerId };
}

/** The outcome of looking a ref up, for callers that must tell a refusal from a miss. */
export type ScenarioRefLookup =
  | { status: 'ok'; location: ScenarioLocation; scenario: ParsedScenario }
  | { status: 'missing'; location: ScenarioLocation; path: string }
  | { status: 'refused'; reason: string };

/**
 * Look a ref up. `refused` when the path is outside `Scenarios/` (checked
 * before any store read) or the mount is not one of the four kinds of owner;
 * `missing` when the owner is fine but the file is gone.
 */
export async function lookupScenarioRef(
  ref: ScenarioRef,
  repos: RepositoryContainer,
): Promise<ScenarioRefLookup> {
  const normalized = normalizeScenarioPath(ref.path);
  if (!normalized.ok) {
    logger.warn('[ScenarioLocation] Refused scenario ref: bad path', {
      mountPointId: ref.mountPointId,
      path: ref.path,
      reason: normalized.error,
    });
    return { status: 'refused', reason: normalized.error };
  }

  const owner = await classify(ref.mountPointId);
  if (!owner) {
    logger.warn('[ScenarioLocation] Refused scenario ref: mount is not a scenario owner', {
      mountPointId: ref.mountPointId,
      path: normalized.path,
    });
    return { status: 'refused', reason: 'That store does not hold scenarios' };
  }

  // Strict: an owner that cannot be read is not a store without scenarios. A record
  // that is damaged has no scenarios to offer.
  const location = await withStrictRepositoryFailures(() => resolveScenarioLocation(owner.scope, owner.id, repos)).catch((error: unknown) => {
    if (isInvalidRowError(error)) return null;
    throw error;
  });
  if (!location) {
    logger.warn('[ScenarioLocation] Refused scenario ref: owner did not resolve', {
      mountPointId: ref.mountPointId,
      scope: owner.scope,
      id: owner.id,
    });
    return { status: 'refused', reason: 'That store does not hold scenarios' };
  }

  const scenario = await location.read(normalized.path);
  if (!scenario) {
    logger.debug('[ScenarioLocation] Scenario ref points at a missing file', {
      mountPointId: ref.mountPointId,
      path: normalized.path,
    });
    return { status: 'missing', location, path: normalized.path };
  }
  return { status: 'ok', location, scenario };
}

