/**
 * What the character routes answer (API contract §5.9): the operations the
 * CLI calls or that three or more client call sites call. Each handler builds
 * its body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { Character, CharacterScenario, CharacterSystemPrompt } from '@/lib/schemas/types';

/**
 * A character's avatar as the character routes answer it: the stored file's id
 * and the path to read it from (`enrichWithDefaultImage`).
 */
export interface CharacterDefaultImage {
  id: string;
  filepath: string;
  url: null;
}

/**
 * One row of `GET /api/v1/characters`: a projection of the character, not the
 * whole entity. A type alias rather than an interface, so a reader that takes
 * any record (`Record<string, unknown>`) accepts it.
 */
export type CharacterListRow = Pick<
  Character,
  'id' | 'name' | 'title' | 'description' | 'defaultImageId' | 'isFavorite' | 'createdAt' | 'updatedAt' | 'tags'
> & {
  defaultImage: CharacterDefaultImage | null;
  controlledBy: Character['controlledBy'];
  canBeCarina: boolean;
  canChooseOutfit: boolean;
  canDrawDiagrams: boolean;
  diagramStyle: Character['diagramStyle'];
  kind: Character['kind'];
  defaultConnectionProfileId: string | null;
  defaultPartnerId: string | null;
  /** The default partner's name, when the partner still exists. */
  defaultPartnerName: string | null;
  defaultTimestampConfig: NonNullable<Character['defaultTimestampConfig']> | null;
  defaultScenarioId: string | null;
  defaultSystemPromptId: string | null;
  defaultImageProfileId: string | null;
  npc: boolean;
  archivedAt: string | null;
  /** Each prompt's id, name and default flag; never its content. */
  systemPrompts: Array<Pick<CharacterSystemPrompt, 'id' | 'name' | 'isDefault'>>;
  scenarios: Array<Pick<CharacterScenario, 'id' | 'title' | 'content'>>;
  _count: { chats: number };
};

/** `GET /api/v1/characters`: newest first, after the archive, NPC and controller filters. */
export interface CharacterListResponse {
  characters: CharacterListRow[];
  count: number;
}

/** `POST /api/v1/characters` (201): the character as created. */
export interface CharacterCreatedResponse {
  character: Character;
}

/** `GET /api/v1/characters/[id]`: the whole character, with its avatar resolved and its chat count. */
export interface CharacterResponse {
  character: Character & { defaultImage: CharacterDefaultImage | null; _count: { chats: number } };
}

/** `PUT /api/v1/characters/[id]`: the character as saved; null only when it vanished during the write. */
export interface CharacterUpdatedResponse {
  character: Character | null;
}

/**
 * `POST /api/v1/characters/[id]?action=avatar`: the character with its new
 * avatar resolved. Every field of the character, or only `defaultImage` when
 * the row vanished during the write.
 */
export interface CharacterAvatarResponse {
  character: Partial<Character> & { defaultImage: CharacterDefaultImage | null };
}

/** `POST /api/v1/characters/[id]?action=archive` (`archiveCharacter`). */
export interface CharacterArchivedResponse {
  archived: boolean;
  archiveFileId: string | null;
  /**
   * False when any prune step failed. The character is still archived and the
   * bundle is still good; archiving again finishes the prune.
   */
  pruneComplete: boolean;
}

/** `POST /api/v1/characters/[id]?action=rehydrate` (`rehydrateCharacter`). */
export interface CharacterRehydratedResponse {
  rehydrated: boolean;
  archived: boolean;
  /**
   * The archive bundle file deliberately left in the library after a
   * successful restore (cheap insurance). Null when the tombstone had no
   * bundle. The UI offers deletion; nothing here deletes it.
   */
  archiveBundleFileId: string | null;
  /** What the bundle import actually put back (absent when there was no bundle). */
  restored?: { memories: number; documents: number; blobs: number };
  /** Non-fatal import warnings, surfaced so a partial restore is visible. */
  warnings: string[];
}

/** `POST /api/v1/characters/[id]/photos` (201): where the photo now lives in the character's vault. */
export interface CharacterPhotoSavedResponse {
  linkId: string;
  mountPointId: string;
  relativePath: string;
  keptAt: string;
  sha256: string;
}

/** `DELETE /api/v1/characters/[id]/photos/[linkId]`: whether the bytes went too (the last link to them). */
export interface CharacterPhotoRemovedResponse {
  deleted: true;
  fileGC: boolean;
}

/** `POST /api/v1/characters/[id]/prompts` (201) and `PUT …/prompts/[promptId]`: the prompt as saved. */
export interface CharacterPromptResponse {
  prompt: CharacterSystemPrompt;
}

/** `POST /api/v1/characters/[id]/scenarios` (201): the scenario as saved. */
export interface CharacterScenarioResponse {
  scenario: CharacterScenario;
}
