/**
 * Characters API v1 - PUT Handler
 *
 * PUT /api/v1/characters/[id] - Update a character
 * PUT /api/v1/characters/[id]?action=depiction-guidelines - Write the Ariel Clause file
 * PUT /api/v1/characters/[id]?action=patch-metadata - Set / unset fact-sheet keys
 *
 * The body schema is derived from the entity (`lib/characters/api-schemas.ts`)
 * and strict: an unknown key is a 400. Prompts and scenarios are not taken
 * here — they have their own per-item routes.
 */

import { exists } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import type { CharacterRow, PhysicalDescription } from '@/lib/schemas/types';
import { logger } from '@/lib/logger';
import { badRequest, conflict, notFound, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { CharacterUpdatedResponse } from '@/lib/api/contract/responses/characters';
import type { RequestContext } from '@/lib/api/middleware';
import { aestheticContentSchema, writeStoreFile, DEPICTION_GUIDELINES_FILENAME } from '@/lib/image-gen/aesthetic';
import { readVaultFile } from '@/lib/characters/vault/readers';
import { parseVaultPhysicalPrompts } from '@/lib/characters/vault/parsers';
import { CHARACTER_PHYSICAL_PROMPTS_JSON_PATH, physicalDescriptionIdFor } from '@/lib/characters/vault/layout';
import { updateCharacterSchema } from '@/lib/characters/api-schemas';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import {
  CharacterMetadataUnreadableError,
  type CharacterUpdate,
} from '@/lib/database/repositories/characters.repository';
import { publishRealtime } from '@/lib/realtime/bus';
import { recompileCharacterSeats } from '@/lib/services/system-prompt-compiler/character-fanout';
import { API } from '@/lib/api/contract';
import { patchMetadataSchema } from '@/lib/api/contract/schemas/characters';

export async function handlePut(
  req: Request,
  ctx: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = ctx;

  // Existence/ownership check only — the raw row, so a character with a broken
  // vault can still be edited (the write routes managed fields back to the
  // vault). findById would throw CharacterVaultUnavailableError → 503.
  const existingCharacter = await repos.characters.findByIdRaw(id);

  if (!exists(existingCharacter)) {
    return notFound('Character');
  }

  return dispatchAction(
    req,
    API['/api/v1/characters/[id]'].PUT,
    {
      // The depiction-guidelines (Ariel Clause) file lives in the character's
      // vault root, not the character row. A side-store write, so it carries
      // the archive guard itself.
      'depiction-guidelines': async () => {
        if (existingCharacter.archivedAt) {
          throw new CharacterArchivedError(id);
        }
        const mountId = existingCharacter.characterDocumentMountPointId;
        if (!mountId) {
          return badRequest('Character has no document vault to store depiction guidelines');
        }
        // Blank content deletes the file, so a body that isn't `{ content: string }`
        // must throw (a 400 from the middleware), never read as blank (#920).
        const { content } = aestheticContentSchema.parse(await req.json());
        await writeStoreFile(mountId, DEPICTION_GUIDELINES_FILENAME, content);
        logger.info('[Characters v1] Depiction guidelines updated', {
          characterId: id,
          length: content.trim().length,
          deleted: content.trim().length === 0,
        });
        publishRealtime('characters', id);
        return successResponse({ success: true });
      },

      // Key-level fact-sheet edits, merged under the character's write chain so
      // two editors (the fact-sheet card, the progressions card) never race a
      // read-merge-replace. The repository primitive stays whole-object replace.
      'patch-metadata': async () => {
        const patch = patchMetadataSchema.parse(await req.json());
        try {
          const character = await repos.characters.patchMetadata(id, {
            set: patch.set ?? {},
            unset: patch.unset ?? [],
          });
          if (!character) return notFound('Character');
          publishRealtime('characters', id);
          return Response.json({ character });
        } catch (error) {
          if (error instanceof CharacterMetadataUnreadableError) {
            return conflict(error.message);
          }
          throw error;
        }
      },
    },
    () => handleUpdateCharacter(req, ctx, id, existingCharacter)
  );
}

const PROMPT_NOT_FOUND = 'System prompt not found on this character';

async function handleUpdateCharacter(
  req: Request,
  ctx: RequestContext,
  id: string,
  existingCharacter: CharacterRow
): Promise<ApiResponse> {
  const { repos } = ctx;
  const body = await req.json();
  const validated = updateCharacterSchema.parse(body);

  // The default prompt is recorded both as this column and as the `isDefault`
  // flag on the prompt itself, so it goes through the repository chokepoint
  // below instead of being written raw.
  const { defaultSystemPromptId, physicalDescription, ...rest } = validated;
  const updatePayload: CharacterUpdate = { ...rest };

  // Before anything is written: a refused update has saved nothing.
  if (defaultSystemPromptId && !(await repos.characters.hasSystemPrompt(id, defaultSystemPromptId))) {
    logger.debug('[Characters v1] Update refused before any write: unknown default prompt', {
      characterId: id,
      defaultSystemPromptId,
    });
    return badRequest(PROMPT_NOT_FOUND);
  }

  if (physicalDescription !== undefined) {
    if (physicalDescription === null) {
      // Clear means clear: both files emptied, `humanoid` kept (#149).
      updatePayload.physicalDescription = null;
    } else {
      // The id is the server's, derived from the vault (D5); no client mints one.
      const now = new Date().toISOString();
      const mountPointId = existingCharacter.characterDocumentMountPointId;
      updatePayload.physicalDescription = {
        ...physicalDescription,
        id: mountPointId ? physicalDescriptionIdFor(mountPointId) : crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      } as PhysicalDescription;
    }
  }

  // The Humanoid flag is baked into every chat's stored identity stack for
  // this character, which a character edit does not otherwise invalidate (no
  // turn reads it: each builds its own).
  // Read the vault's current value so a flip can be fanned out below.
  const incomingHumanoid = physicalDescription ? physicalDescription.humanoid : undefined;
  let previousHumanoid: boolean | undefined;
  if (incomingHumanoid !== undefined && existingCharacter.characterDocumentMountPointId) {
    const raw = await readVaultFile(existingCharacter.characterDocumentMountPointId, CHARACTER_PHYSICAL_PROMPTS_JSON_PATH, id);
    previousHumanoid = (raw === null ? null : parseVaultPhysicalPrompts(raw, id))?.humanoid ?? true;
  }

  // A PUT carrying nothing but the default prompt leaves an empty payload, and
  // an empty patch is not a write anyone asked for — the archive guard reads one
  // as an unsanctioned edit.
  const savesFields = Object.keys(updatePayload).length > 0;
  let character =
    savesFields
      ? await repos.characters.update(id, updatePayload)
      : await repos.characters.findById(id);
  if (savesFields && !character) return notFound('Character');

  let promptGone = false;
  if (defaultSystemPromptId !== undefined) {
    const updated = await repos.characters.setDefaultSystemPrompt(id, defaultSystemPromptId);
    if (updated) {
      character = updated;
    } else if (savesFields) {
      // Deleted since the check above. The other fields are saved, so the rest
      // of this request still runs before the answer says what was not.
      promptGone = true;
    } else {
      return badRequest(PROMPT_NOT_FOUND);
    }
  }

  if (previousHumanoid !== undefined && previousHumanoid !== incomingHumanoid) {
    const fanout = await recompileCharacterSeats(id, { reason: 'humanoid flag changed' });
    logger.debug('[Characters v1] Humanoid flag changed; identity stacks recompiled', {
      characterId: id,
      humanoid: incomingHumanoid,
      ...fanout,
    });
  }

  // A second tab (or the workspace's other pane) refetches on this topic: the
  // character's own queries, and every character list (the topic map carries
  // a row hint to the lists, since a list shows the name, title and picture).
  publishRealtime('characters', id);

  if (promptGone) {
    logger.warn('[Characters v1] The default prompt was deleted while the character was being saved', {
      characterId: id,
      defaultSystemPromptId,
    });
    return conflict('The system prompt chosen as the default was deleted in the meantime. The other changes were saved.');
  }

  logger.info('[Characters v1] Character updated', { characterId: id, fields: Object.keys(validated) });

  return successResponse<CharacterUpdatedResponse>({ character });
}
