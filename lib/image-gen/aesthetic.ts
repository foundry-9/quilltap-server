/**
 * Default image aesthetics + the Ariel Clause.
 *
 * Single source of truth for finding, reading, and writing the three guidance
 * files that shape image-prompt generation:
 *
 *   - `lantern-aesthetics.md`  — general / scene / background look
 *   - `aurora-aesthetics.md`   — how people and their outfits are depicted
 *   - `depiction-guidelines.md` — per-character depiction override (Ariel Clause)
 *
 * Aesthetics resolve across two tiers, project-overrides-global, per file and
 * independently: the active chat's project **official** document store first,
 * then the Quilltap General singleton store. The Ariel Clause is NOT tiered —
 * it reads only the depicted character's own vault root.
 *
 * Null, `[]` and `''` mean that there is no guidance. A read that fails throws:
 * for image generation (`resolveAesthetic`, `resolveDepictionGuidelines`,
 * `getProjectOfficialMountPointId`) an `ImageGuidanceUnreadableError`, and the
 * picture is not made, because the guidelines are mandatory and one tier's look
 * must not stand in for another's; for the editors (`readStoreFile`,
 * `readAestheticForMount`, `readAesthetic`) the read's own error, because an
 * editor opened empty over text that is still there would save over it (#1059).
 */

import { z } from 'zod';
import { requestUrl } from '@/lib/api/request-url';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import {
  writeDatabaseDocument,
  deleteDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { assertFixedPathsFree } from '@/lib/mount-index/vault-projection';
import { deleteClosingDocuments } from '@/lib/documents/core';
import type { OutwardCharacter } from '@/lib/characters/outward';
import { wearsOwnFace } from '@/lib/image-gen/depicted-figure';
import { readGuidance } from '@/lib/image-gen/guidance-error';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('ImageGen:Aesthetic');

export const LANTERN_AESTHETICS_FILENAME = 'lantern-aesthetics.md';
export const AURORA_AESTHETICS_FILENAME = 'aurora-aesthetics.md';
export const DEPICTION_GUIDELINES_FILENAME = 'depiction-guidelines.md';

export type AestheticKind = 'lantern' | 'aurora';

const FILENAME_BY_KIND: Record<AestheticKind, string> = {
  lantern: LANTERN_AESTHETICS_FILENAME,
  aurora: AURORA_AESTHETICS_FILENAME,
};

/** Default cap for an aesthetic block fed into a prompt-crafting call. */
const DEFAULT_AESTHETIC_MAX_CHARS = 4000;
/** Default cap for a single character's depiction-guidelines block. */
const DEFAULT_DEPICTION_MAX_CHARS = 2000;

// ============================================================================
// Low-level store-file primitives (private)
// ============================================================================

/**
 * Read a single named file from one store, trimmed and capped. Returns null
 * when the file is absent or empty/whitespace-only. Whitespace-only is treated
 * as absent so a hand-dropped empty file never suppresses the fallback tier.
 *
 * @param guidance what the file is to the person asking for the picture
 * @throws ImageGuidanceUnreadableError when the read fails
 */
async function readStoreFileInternal(
  mountPointId: string,
  filename: string,
  maxChars: number,
  guidance: string,
): Promise<{ content: string; capped: boolean } | null> {
  const doc = await readGuidance(
    guidance,
    () => getRepositories().docMountDocuments.findByMountPointAndPath(mountPointId, filename),
    { mountPointId, filename },
  );
  const trimmed = (doc?.content ?? '').trim();
  if (!trimmed) return null;
  if (trimmed.length > maxChars) {
    return { content: trimmed.slice(0, maxChars), capped: true };
  }
  return { content: trimmed, capped: false };
}

/**
 * Read a named file from a single store for the editors (raw, untrimmed,
 * uncapped — the editor shows exactly what is on disk). Returns '' only when the
 * store holds no document there.
 *
 * @throws when the read fails, so the route answers an error, never empty content
 */
export async function readStoreFile(
  mountPointId: string,
  filename: string,
): Promise<string> {
  try {
    const repos = getRepositories();
    const doc = await repos.docMountDocuments.findByMountPointAndPath(mountPointId, filename);
    logger.debug('Store file read for its editor', {
      mountPointId,
      filename,
      found: doc !== null,
      contentLength: doc?.content.length ?? 0,
    });
    return doc?.content ?? '';
  } catch (err) {
    logger.warn('Failed to read store file for its editor', {
      mountPointId,
      filename,
      error: getErrorMessage(err),
    });
    throw err;
  }
}

/**
 * Editor writer: empty/whitespace content deletes the file (so clearing a
 * project override restores the fallback) and closes it wherever it is open in
 * Document Mode; otherwise create-or-update it. An
 * upload that is not a document at that path refuses both with
 * `FixedPathOccupiedError` (#1033).
 */
export async function writeStoreFile(
  mountPointId: string,
  filename: string,
  content: string,
): Promise<void> {
  await assertFixedPathsFree(mountPointId, [filename]);
  if (!content || !content.trim()) {
    const removed = await deleteClosingDocuments(
      { mountPointId, relativePath: filename }, () => deleteDatabaseDocument(mountPointId, filename));
    logger.debug('Store file cleared from its editor', { mountPointId, filename, removed });
    return;
  }
  await writeDatabaseDocument(mountPointId, filename, content);
  logger.debug('Store file written from its editor', { mountPointId, filename, contentLength: content.length });
}

// ============================================================================
// Project official store resolution
// ============================================================================

/**
 * The project's official document store mount id, or null. Reads the slim row
 * via `findByIdRaw` (no validating overlay — it can throw mid-transition). Pass
 * the active chat's `projectId`; a null/absent project yields null (global-only
 * resolution).
 *
 * @throws ImageGuidanceUnreadableError when the project cannot be read: its look
 *   overrides the general one, so "could not read" is not "has none"
 */
export async function getProjectOfficialMountPointId(
  projectId?: string | null,
): Promise<string | null> {
  if (!projectId) return null;
  const row = await readGuidance(
    "the project's style notes",
    () => getRepositories().projects.findByIdRaw(projectId),
    { projectId },
  );
  return row?.officialMountPointId ?? null;
}

// ============================================================================
// Aesthetic resolution (tiered: project official overrides Quilltap General)
// ============================================================================

interface ResolveAestheticArgs {
  kind: AestheticKind;
  /** Project tier — the project's OFFICIAL store. Null/undefined ⇒ global only. */
  projectOfficialMountPointId?: string | null;
  maxChars?: number;
}

/**
 * Resolve one aesthetic file. Project official store overrides Quilltap General;
 * returns null when neither tier has (non-empty) content.
 *
 * @throws ImageGuidanceUnreadableError when a tier it comes to cannot be read
 */
export async function resolveAesthetic(
  args: ResolveAestheticArgs,
): Promise<string | null> {
  const { kind } = args;
  const maxChars = args.maxChars ?? DEFAULT_AESTHETIC_MAX_CHARS;
  const filename = FILENAME_BY_KIND[kind];

  // Project tier first.
  if (args.projectOfficialMountPointId) {
    const hit = await readStoreFileInternal(args.projectOfficialMountPointId, filename, maxChars, "the project's style notes");
    if (hit) {
      return hit.content;
    }
  }

  // Global tier fallback.
  const generalMountId = await readGuidance('the general style notes', getGeneralMountPointId, { kind });
  if (generalMountId) {
    const hit = await readStoreFileInternal(generalMountId, filename, maxChars, 'the general style notes');
    if (hit) {
      return hit.content;
    }
  }

  logger.debug('No aesthetic resolved (neither tier had content)', { kind });
  return null;
}

/**
 * Single-tier read for the editors: show exactly this store's file (no
 * fallback). Returns '' when absent.
 *
 * @throws when the read fails
 */
export async function readAestheticForMount(
  mountPointId: string,
  kind: AestheticKind,
): Promise<string> {
  return readStoreFile(mountPointId, FILENAME_BY_KIND[kind]);
}

/** Editor writer for an aesthetic file; empty content deletes it. */
export async function writeAestheticForMount(
  mountPointId: string,
  kind: AestheticKind,
  content: string,
): Promise<void> {
  await writeStoreFile(mountPointId, FILENAME_BY_KIND[kind], content);
}

// ============================================================================
// Shared route helpers (project + system aesthetic editors)
// ============================================================================

/**
 * Parse the `kind` query param for an aesthetic editor route. Returns the typed
 * kind, or null when absent/invalid (caller responds with a 400).
 */
export function parseAestheticKind(req: Request): AestheticKind | null {
  const kind = requestUrl(req).searchParams.get('kind');
  return kind === 'lantern' || kind === 'aurora' ? kind : null;
}

/** Request-body schema for the aesthetic editor PUT routes. */
export const aestheticContentSchema = z.object({ content: z.string() });

/**
 * Single-tier read for an aesthetic editor route: `''` when the file is absent,
 * so callers can return the value directly.
 *
 * @throws when the read fails; the route lets it through to the middleware's 500
 */
export async function readAesthetic(
  mountPointId: string,
  kind: AestheticKind,
): Promise<string> {
  return readAestheticForMount(mountPointId, kind);
}

/** Editor writer for an aesthetic editor route; empty content deletes the file. */
export async function writeAesthetic(
  mountPointId: string,
  kind: AestheticKind,
  content: string,
): Promise<void> {
  await writeAestheticForMount(mountPointId, kind, content);
}

// ============================================================================
// The Ariel Clause — per-character depiction guidelines (NOT tiered)
// ============================================================================

export interface DepictionGuideline {
  characterId: string;
  characterName: string;
  content: string;
}

interface DepictedCharacter {
  id: string;
  name: string;
  characterDocumentMountPointId?: string | null;
}

/**
 * One depicted character: the real character (whose vault holds the
 * guidelines) and the face the picture shows (the outward door's view).
 */
export interface DepictedSubject {
  /** The real character on the seat. */
  character: DepictedCharacter;
  /** Who the picture shows. */
  outward: Pick<OutwardCharacter, 'knownCharacterId' | 'name'>;
}

/**
 * For each depicted character, read `depiction-guidelines.md` from that
 * character's own vault root. Characters without a vault or without the file
 * are skipped. Each contributing guideline is logged at INFO level — it is a
 * mandatory clause and its application must be auditable.
 *
 * A guideline is the real character's, so it applies only to a figure drawn
 * as themself (`wearsOwnFace`): a figure the picture shows as somebody else
 * (a disguise) is skipped, and its vault is never opened.
 *
 * Reads only the character's own vault; unaffected by project/global tiers.
 *
 * @throws ImageGuidanceUnreadableError when one that applies cannot be read
 */
export async function resolveDepictionGuidelines(
  subjects: DepictedSubject[],
  maxCharsEach: number = DEFAULT_DEPICTION_MAX_CHARS,
): Promise<DepictionGuideline[]> {
  const out: DepictionGuideline[] = [];
  for (const subject of subjects) {
    const character = subject.character;
    if (!wearsOwnFace({ characterId: character.id, outward: subject.outward })) {
      logger.debug('Character is not drawn as themself; skipping depiction guidelines', {
        characterId: character.id,
      });
      continue;
    }
    if (!character.characterDocumentMountPointId) {
      logger.debug('Character has no vault; skipping depiction guidelines', {
        characterId: character.id,
        characterName: character.name,
      });
      continue;
    }
    const hit = await readStoreFileInternal(
      character.characterDocumentMountPointId,
      DEPICTION_GUIDELINES_FILENAME,
      maxCharsEach,
      `${subject.outward.name}'s depiction guidelines`,
    );
    if (!hit) {
      logger.debug('No depiction guidelines for character', {
        characterId: character.id,
        characterName: character.name,
        mountPointId: character.characterDocumentMountPointId,
      });
      continue;
    }
    logger.info('Applying mandatory depiction guidelines for character', {
      characterId: character.id,
      characterName: character.name,
      mountPointId: character.characterDocumentMountPointId,
      length: hit.content.length,
      capped: hit.capped,
    });
    out.push({
      characterId: character.id,
      characterName: subject.outward.name,
      content: hit.content,
    });
  }
  return out;
}
