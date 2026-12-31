/**
 * Subprompts — smaller, optional instructions kept in a character's vault.
 *
 * A subprompt is one Markdown file in the root-level `Subprompts/` folder of a
 * character's database-backed vault: a `title` in the frontmatter, the
 * instruction itself as the body, written in the second person like every
 * other prompt the character receives. A chat picks which of them are in play
 * per participant (`selectedSubpromptIds` on the participant record), and the
 * chosen ones ride into the compiled identity stack directly after the
 * character's system prompt — and into the green-room dressing call when the
 * character chooses their own opening outfit.
 *
 * The folder is a lazy convention like Suparṇā's `Mail/` and Pascal's `Tools/`:
 * never scaffolded, created on the first write, and a missing folder lists as
 * empty rather than erroring.
 *
 * A subprompt's id is its frontmatter `id:` when that is a valid id, else its
 * file name without `.md`. Every save writes the id it resolved, so a file
 * renamed or copied in the Scriptorium after its first save keeps the id a
 * chat selected it by; a file never saved by Quilltap is known by its name
 * until it is. Two files claiming one id are separated on every listing
 * ({@link separateSubpromptIds}), and every lookup by id goes through that
 * listing ({@link findSubpromptInVault}), never a path built from the id.
 *
 * Everything here is a content read/write, a folder ensure, or a single-file
 * delete. Reads and writes are meant for the parent (API routes and the
 * identity-stack compiler); nothing here is called from the forked job child.
 *
 * @module subprompts
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { isNameTakenInStore } from '@/lib/mount-index/vault-projection';
import {
  listDatabaseFiles,
  readDatabaseDocument,
  writeDatabaseDocument,
  deleteDatabaseDocument,
  DatabaseStoreError,
} from '@/lib/mount-index/database-store';
import { parseFrontmatter, serializeFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import { compareTitles } from '@/lib/utils/title-sort';
import { slugify } from '@/lib/utils/slug';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('Subprompts');

/** Root-level vault folder holding a character's subprompts. */
export const SUBPROMPTS_FOLDER = 'Subprompts';

/** Longest title accepted; also bounds the derived file name. */
export const SUBPROMPT_TITLE_MAX_LENGTH = 100;

/** Longest id accepted — a file name sans extension. */
export const SUBPROMPT_ID_MAX_LENGTH = 120;

/** A subprompt as read from the vault. */
export interface Subprompt {
  /**
   * Frontmatter `id` when valid, else the file name without `.md` — stable
   * across title edits, and across renames once the file has been saved.
   */
  id: string;
  /** The file's real vault-relative path, `Subprompts/<file name>.md`. */
  path: string;
  /** From frontmatter `title`; falls back to the id when absent. */
  title: string;
  /** The instruction body (no frontmatter). */
  content: string;
  /** ISO 8601 timestamp of the underlying file's last modification. */
  updatedAt: string;
}

/** The slice of a subprompt a prompt builder needs. */
export interface SubpromptForPrompt {
  title: string;
  content: string;
}

export class SubpromptNotFoundError extends Error {
  constructor(public readonly characterId: string, public readonly subpromptId: string) {
    super(`Subprompt "${subpromptId}" not found for character ${characterId}`);
    this.name = 'SubpromptNotFoundError';
  }
}

export class SubpromptValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubpromptValidationError';
  }
}

// ── Pure helpers ──────────────────────────────────────────────────────────────

/**
 * A subprompt id is one path segment: no slashes, no `.`/`..`, no control or
 * filesystem-reserved characters, and short enough to be a file name.
 */
export function isValidSubpromptId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  if (id.length === 0 || id.length > SUBPROMPT_ID_MAX_LENGTH) return false;
  if (id === '.' || id === '..') return false;
  if (/[\\\/<>:"|?*]/.test(id)) return false;
  for (let i = 0; i < id.length; i += 1) { if (id.charCodeAt(i) < 32) return false; }
  if (id.trim() !== id) return false;
  return true;
}

/**
 * The path a new subprompt with this id is written to, and the last-resort
 * guess for a lookup (see {@link findSubpromptInVault}). An existing file may
 * live elsewhere: its id travels in its frontmatter.
 */
export function subpromptPathForId(id: string): string {
  return `${SUBPROMPTS_FOLDER}/${id}.md`;
}

/**
 * Derive a file-name slug from a title: accents folded, lower-case,
 * letters/digits/hyphens only, collapsed, trimmed, capped. A title that yields nothing becomes
 * `subprompt`.
 */
export function slugifySubpromptTitle(title: string): string {
  return slugify(title, { maxLength: 60, fallback: 'subprompt' });
}

/**
 * Compose the on-disk content: frontmatter (`id` before `title`) + a blank
 * line + the body. The YAML writer quotes an id that would read back as
 * anything but that string (`"2024"`, `"true"`).
 */
export function composeSubpromptContent(id: string, title: string, content: string): string {
  return `${serializeFrontmatter({ id, title })}\n${content.trim()}\n`;
}

/**
 * Parse a subprompt file. `fileId` is the file name without `.md`: the id
 * when the frontmatter carries no valid `id`, and the title when it carries
 * no `title`, so a file dropped straight into the folder still lists.
 * `relativePath` is where the file really is (default: where a file named
 * `fileId` would be).
 */
export function parseSubpromptContent(
  fileId: string,
  raw: string,
  updatedAt: string,
  relativePath: string = subpromptPathForId(fileId),
): Subprompt {
  const parsed = parseFrontmatter(raw);
  const data = parsed.data ?? {};
  const body = raw.slice(parsed.bodyStartOffset).replace(/^(?:\r?\n)+/, '').trimEnd();
  const id = isValidSubpromptId(data.id) ? data.id : fileId;
  const title = typeof data.title === 'string' && data.title.trim().length > 0
    ? data.title.trim()
    : fileId;
  return { id, path: relativePath, title, content: body, updatedAt };
}

/** The file name without `.md` — the id a file has when its frontmatter names none. */
export function subpromptFileId(relativePath: string): string {
  const fileName = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  return fileName.replace(/\.md$/i, '');
}

/**
 * Two files may claim one frontmatter `id` — a copy made in the Scriptorium
 * copies the frontmatter. The rule, applied to every listing (ids compared
 * without regard to case): among the claimants of one id, the file whose own
 * name is that id keeps it, otherwise the first in path order does. Every
 * other claimant takes its file name, or — when some file already holds that
 * — its file name with `-2`, `-3` … (the suffix rule a create uses). The next
 * save of such a file stamps the id it was given.
 *
 * Mirrors `separateDuplicateItemIds` (`lib/characters/vault/parsers.ts`), kept
 * to the subprompt's id space: a short name, not a UUID. The order of
 * `subprompts` is kept; each one's `path` must be its real path.
 */
export function separateSubpromptIds(
  subprompts: readonly Subprompt[],
  context: { vaultId?: string } = {},
): Subprompt[] {
  const byPath = subprompts
    .map((s, index) => ({ s, index }))
    .sort((a, b) => a.s.path.localeCompare(b.s.path));

  const claimants = new Map<string, Array<{ s: Subprompt; index: number }>>();
  for (const entry of byPath) {
    const key = entry.s.id.toLowerCase();
    const list = claimants.get(key);
    if (list) list.push(entry);
    else claimants.set(key, [entry]);
  }

  const taken = new Set<string>(claimants.keys());
  const out = subprompts.slice();
  for (const [key, list] of claimants) {
    if (list.length < 2) continue;
    const keeper = list.find((e) => subpromptFileId(e.s.path).toLowerCase() === key) ?? list[0];
    for (const entry of list) {
      if (entry === keeper) continue;
      const base = subpromptFileId(entry.s.path);
      let id = base;
      let n = 2;
      while (taken.has(id.toLowerCase())) {
        id = `${base}-${n}`;
        n += 1;
      }
      taken.add(id.toLowerCase());
      logger.warn('Two subprompt files claim one id; the other file takes its own name', {
        vaultId: context.vaultId,
        claimedId: entry.s.id,
        keptPath: keeper.s.path,
        relativePath: entry.s.path,
        newId: id,
      });
      out[entry.index] = { ...entry.s, id };
    }
  }
  return out;
}

/**
 * Only files directly inside `Subprompts/` count — `listDatabaseFiles` filters
 * by prefix, so a nested `Subprompts/drafts/x.md` would otherwise sneak in.
 */
function isRootSubpromptFile(relativePath: string): boolean {
  const prefix = `${SUBPROMPTS_FOLDER}/`;
  if (!relativePath.toLowerCase().startsWith(prefix.toLowerCase())) return false;
  const rest = relativePath.slice(prefix.length);
  return !rest.includes('/') && rest.toLowerCase().endsWith('.md');
}

function validateTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    throw new SubpromptValidationError('A subprompt needs a title');
  }
  if (trimmed.length > SUBPROMPT_TITLE_MAX_LENGTH) {
    throw new SubpromptValidationError(
      `A subprompt title is at most ${SUBPROMPT_TITLE_MAX_LENGTH} characters`,
    );
  }
  return trimmed;
}

function validateContent(content: string): string {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    throw new SubpromptValidationError('A subprompt needs some instruction text');
  }
  return trimmed;
}

// ── Vault resolution ─────────────────────────────────────────────────────────

/**
 * The vault id for reads: overlay-free lookup so a broken vault does not turn
 * a listing into a throw. `null` when the character is missing or has no
 * vault. Archived characters still resolve — reads are harmless, and a chat
 * that still carries the seat should keep compiling the same prompt.
 */
async function resolveVaultForRead(characterId: string): Promise<string | null> {
  const repos = getRepositories();
  const character = await repos.characters.findByIdRaw(characterId);
  return character?.characterDocumentMountPointId ?? null;
}

/**
 * The vault id for writes. Refuses an archived character (the vault is a
 * tombstone) and provisions a vault for a live character that somehow lacks
 * one — the same posture as the wardrobe writers.
 */
async function resolveVaultForWrite(characterId: string): Promise<string> {
  const repos = getRepositories();
  const character = await repos.characters.findByIdRaw(characterId);
  if (!character) {
    throw new SubpromptNotFoundError(characterId, '(character)');
  }
  if (character.archivedAt) {
    throw new CharacterArchivedError(characterId);
  }
  if (character.characterDocumentMountPointId) {
    return character.characterDocumentMountPointId;
  }
  const ensured = await ensureCharacterVault(character);
  logger.warn('Provisioned a vault for a character with none before writing a subprompt', {
    characterId,
    mountPointId: ensured.mountPointId,
  });
  return ensured.mountPointId;
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * List a vault's subprompts, sorted by title (then id), with duplicate ids
 * separated ({@link separateSubpromptIds}). A missing or empty folder is
 * `[]`, never an error; a file that fails to read is skipped with a warning
 * so one bad file cannot hide the rest.
 */
export async function listSubpromptsInVault(vaultId: string): Promise<Subprompt[]> {
  const entries = await listDatabaseFiles(vaultId, { folder: SUBPROMPTS_FOLDER });
  const files = entries.filter((e) => e.kind !== 'folder' && isRootSubpromptFile(e.relativePath));

  const parsed: Subprompt[] = [];
  for (const entry of files) {
    try {
      const { content, mtime } = await readDatabaseDocument(vaultId, entry.relativePath);
      const updatedAt = new Date(mtime).toISOString();
      parsed.push(parseSubpromptContent(subpromptFileId(entry.relativePath), content, updatedAt, entry.relativePath));
    } catch (error) {
      logger.warn('Skipping unreadable subprompt file', {
        vaultId,
        relativePath: entry.relativePath,
        error: getErrorMessage(error),
      });
    }
  }

  const out = separateSubpromptIds(parsed, { vaultId });
  out.sort((a, b) => compareTitles(a.title, b.title) || a.id.localeCompare(b.id));
  logger.debug('Listed subprompts', { vaultId, count: out.length });
  return out;
}

/**
 * Find one subprompt in a vault by id (case-insensitive) through the
 * listing, so a renamed file is found by the id in its frontmatter. When no
 * listed file has the id and none was listed at `Subprompts/<id>.md` (a file
 * the listing could not read), that path is tried directly; it counts only
 * if it resolves to the id asked for. `null` when absent.
 */
export async function findSubpromptInVault(vaultId: string, subpromptId: string): Promise<Subprompt | null> {
  if (!isValidSubpromptId(subpromptId)) return null;
  const wanted = subpromptId.toLowerCase();
  const listed = await listSubpromptsInVault(vaultId);
  const hit = listed.find((s) => s.id.toLowerCase() === wanted);
  if (hit) {
    logger.debug('Found subprompt by id', { vaultId, subpromptId, path: hit.path });
    return hit;
  }

  const guess = subpromptPathForId(subpromptId);
  if (listed.some((s) => s.path.toLowerCase() === guess.toLowerCase())) {
    logger.debug('Subprompt id not found; the file of that name has another id', { vaultId, subpromptId });
    return null;
  }
  try {
    const { content, mtime } = await readDatabaseDocument(vaultId, guess);
    const found = parseSubpromptContent(subpromptId, content, new Date(mtime).toISOString(), guess);
    if (found.id.toLowerCase() !== wanted) return null;
    logger.debug('Found subprompt by path fallback', { vaultId, subpromptId, path: guess });
    return found;
  } catch (error) {
    if (error instanceof DatabaseStoreError && error.code === 'NOT_FOUND') {
      logger.debug('Subprompt not found', { vaultId, subpromptId });
      return null;
    }
    throw error;
  }
}

/** List a character's subprompts. No vault → `[]`. */
export async function listCharacterSubprompts(characterId: string): Promise<Subprompt[]> {
  const vaultId = await resolveVaultForRead(characterId);
  if (!vaultId) {
    logger.debug('Character has no vault; no subprompts', { characterId });
    return [];
  }
  return listSubpromptsInVault(vaultId);
}

/** Read one subprompt by id. `null` when absent (or the character has no vault). */
export async function readCharacterSubprompt(
  characterId: string,
  subpromptId: string,
): Promise<Subprompt | null> {
  if (!isValidSubpromptId(subpromptId)) return null;
  const vaultId = await resolveVaultForRead(characterId);
  if (!vaultId) return null;
  return findSubpromptInVault(vaultId, subpromptId);
}

/**
 * Resolve a participant's selection to the subprompts that still exist, in
 * the order they appear in the vault listing (by title) so the prompt is
 * stable regardless of the order boxes were ticked. Ids that no longer match
 * a file are dropped with a debug log — a deleted subprompt must never sink a
 * turn. Fails soft to `[]` on any read error for the same reason.
 */
export async function resolveSelectedSubprompts(
  characterId: string,
  selectedIds: readonly string[] | null | undefined,
): Promise<SubpromptForPrompt[]> {
  if (!selectedIds || selectedIds.length === 0) return [];
  try {
    const all = await listCharacterSubprompts(characterId);
    const wanted = new Set(selectedIds.map((id) => id.toLowerCase()));
    const found = all.filter((s) => wanted.has(s.id.toLowerCase()));
    if (found.length !== wanted.size) {
      logger.debug('Some selected subprompts no longer exist', {
        characterId,
        selected: selectedIds.length,
        found: found.length,
      });
    }
    return found.map(({ title, content }) => ({ title, content }));
  } catch (error) {
    logger.warn('Failed to resolve selected subprompts — continuing without them', {
      characterId,
      error: getErrorMessage(error),
    });
    return [];
  }
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Create a subprompt. Ensures the `Subprompts/` folder exists first, picks an
 * id from the title that no file holds — neither as its resolved id (a
 * renamed file keeps its id in its frontmatter) nor as its file name (the new
 * file's path) — and writes the file with that id in its frontmatter.
 */
export async function createCharacterSubprompt(
  characterId: string,
  input: { title: string; content: string },
): Promise<Subprompt> {
  const title = validateTitle(input.title);
  const content = validateContent(input.content);
  const vaultId = await resolveVaultForWrite(characterId);

  // ensureFolderPath is idempotent (mkdir -p); writeDatabaseDocument also
  // creates parents, but the explicit ensure makes the folder row exist even
  // before the first listing.
  await ensureFolderPath(vaultId, SUBPROMPTS_FOLDER);

  const existing = new Set<string>();
  for (const s of await listSubpromptsInVault(vaultId)) {
    existing.add(s.id.toLowerCase());
    existing.add(subpromptFileId(s.path).toLowerCase());
  }
  // The listing skips a file it cannot read as text, such as an upload kept
  // whole as a blob; that file still holds its name (#960).
  const isTaken = async (candidate: string): Promise<boolean> => {
    if (existing.has(candidate.toLowerCase())) return true;
    if (!(await isNameTakenInStore(vaultId, subpromptPathForId(candidate)))) return false;
    logger.debug('Subprompt name is held by a folder, or by a file the listing cannot read', { characterId, vaultId, subpromptId: candidate });
    return true;
  };
  const base = slugifySubpromptTitle(title);
  let id = base;
  let n = 2;
  while (await isTaken(id)) {
    id = `${base}-${n}`;
    n += 1;
  }

  const { mtime } = await writeDatabaseDocument(
    vaultId,
    subpromptPathForId(id),
    composeSubpromptContent(id, title, content),
  );
  logger.info('Created subprompt', { characterId, vaultId, subpromptId: id });
  return { id, path: subpromptPathForId(id), title, content, updatedAt: new Date(mtime).toISOString() };
}

/**
 * Update a subprompt's title and/or content in place, wherever its file now
 * is. The id never changes, and is written into the frontmatter: the first
 * save of a file that carried none stamps its current file name, so a later
 * rename keeps it selected.
 */
export async function updateCharacterSubprompt(
  characterId: string,
  subpromptId: string,
  patch: { title?: string; content?: string },
): Promise<Subprompt> {
  if (!isValidSubpromptId(subpromptId)) {
    throw new SubpromptNotFoundError(characterId, subpromptId);
  }
  const vaultId = await resolveVaultForWrite(characterId);
  const current = await findSubpromptInVault(vaultId, subpromptId);
  if (!current) {
    throw new SubpromptNotFoundError(characterId, subpromptId);
  }

  const title = patch.title !== undefined ? validateTitle(patch.title) : current.title;
  const content = patch.content !== undefined ? validateContent(patch.content) : current.content;

  const { mtime } = await writeDatabaseDocument(
    vaultId,
    current.path,
    composeSubpromptContent(current.id, title, content),
  );
  logger.info('Updated subprompt', {
    characterId,
    vaultId,
    subpromptId: current.id,
    path: current.path,
    changed: Object.keys(patch).filter((k) => patch[k as keyof typeof patch] !== undefined),
  });
  return { id: current.id, path: current.path, title, content, updatedAt: new Date(mtime).toISOString() };
}

/** Delete a subprompt. Returns false when there was nothing to delete. */
export async function deleteCharacterSubprompt(
  characterId: string,
  subpromptId: string,
): Promise<boolean> {
  if (!isValidSubpromptId(subpromptId)) return false;
  const vaultId = await resolveVaultForWrite(characterId);
  const current = await findSubpromptInVault(vaultId, subpromptId);
  if (!current) {
    logger.info('Deleted subprompt', { characterId, vaultId, subpromptId, deleted: false });
    return false;
  }
  const { deleteClosingDocuments } = await import('@/lib/documents/core');
  const deleted = await deleteClosingDocuments({ mountPointId: vaultId, relativePath: current.path }, () => deleteDatabaseDocument(vaultId, current.path));
  logger.info('Deleted subprompt', { characterId, vaultId, subpromptId, path: current.path, deleted });
  return deleted;
}
