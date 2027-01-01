/**
 * A character vault's health, and the one repair the system may perform on it
 * (D1, D10 of refactor-character-repository-and-vault.md).
 *
 * The report reads the row and the layout files directly — it never hydrates,
 * so it answers for exactly the characters `findById` refuses (a 503). The
 * repair seeds an ABSENT `properties.json` / `metadata.json` (or scaffolds a
 * vault the character lacks entirely) and nothing else: a present file that
 * fails to parse is reported and left for the operator, because the settings
 * and the content it holds live nowhere else (#148). An upload that is not a
 * document at a layout path is reported as present and unreadable; the repair
 * renames one at `properties.json` aside, and leaves any other alone (#1033).
 *
 * @module characters/vault/health
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { CharacterRow } from '@/lib/schemas/character.types';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { storeExists } from '@/lib/mount-index/ensure-official-store';
import { isPathLinked } from '@/lib/mount-index/vault-projection';
import {
  CHARACTER_METADATA_JSON_PATH,
  CHARACTER_PHYSICAL_PROMPTS_JSON_PATH,
  CHARACTER_PROPERTIES_JSON_PATH,
  CHARACTER_VAULT_ANCHOR_PATH,
  CHARACTER_VAULT_FILE_PATHS,
  CHARACTER_VAULT_KEYSTONES,
  parsePropertiesStrict,
} from './layout';
import { CharacterVaultMetadataSchema, CharacterVaultPhysicalPromptsSchema } from './file-schemas';
import { ensureCharacterMetadataFile, ensureCharacterPropertiesFile } from './scaffold';
import { getErrorMessage } from '@/lib/error-utils';
import type { CharacterVaultHealth, VaultFileHealth } from './health.types';

export type { CharacterVaultHealth, VaultFileHealth } from './health.types';

/** The files the repair may seed when they are absent (D1). Never a present file. */
const SEEDABLE = [CHARACTER_PROPERTIES_JSON_PATH, CHARACTER_METADATA_JSON_PATH] as const;

/** Why a layout path held by an upload that is not a document cannot be read. */
const HELD_BY_UPLOAD = 'an uploaded file that is not readable as text holds this name';

function parseError(path: string, raw: string, ctx: { characterId: string; mountPointId: string }): string | null {
  try {
    if (path === CHARACTER_PROPERTIES_JSON_PATH) {
      parsePropertiesStrict(raw, ctx);
      return null;
    }
    if (path === CHARACTER_METADATA_JSON_PATH) {
      const result = CharacterVaultMetadataSchema.safeParse(JSON.parse(raw));
      return result.success ? null : 'not a JSON object';
    }
    if (path === CHARACTER_PHYSICAL_PROMPTS_JSON_PATH) {
      const result = CharacterVaultPhysicalPromptsSchema.safeParse(JSON.parse(raw));
      return result.success ? null : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    }
    // Markdown is text; any content reads.
    return null;
  } catch (error) {
    const message = getErrorMessage(error);
    // The strict parser's error leads with who and where; the report wants why.
    return message.replace(/^Character \S+ has no usable vault \([^)]*\): /, '');
  }
}

/**
 * Report on a character's vault, from the row and the file list alone.
 *
 * @throws when one of them cannot be read: "absent" is what the repair seeds
 */
export function inspectCharacterVault(row: CharacterRow): Promise<CharacterVaultHealth> {
  return withStrictRepositoryFailures(() => inspect(row));
}

async function inspect(row: CharacterRow): Promise<CharacterVaultHealth> {
  const repos = getRepositories();
  const mountPointId = row.characterDocumentMountPointId ?? null;
  // A vault whose row is damaged is there all the same: the repair makes one only where there is none.
  const linked = mountPointId !== null && (await storeExists(mountPointId));
  const ctx = { characterId: row.id, mountPointId: mountPointId ?? '' };

  const files: VaultFileHealth[] = [];
  const heldByUpload = new Set<string>();
  for (const path of CHARACTER_VAULT_FILE_PATHS) {
    const keystone = CHARACTER_VAULT_KEYSTONES.includes(path);
    const doc = linked ? await repos.docMountDocuments.findByMountPointAndPath(mountPointId as string, path) : null;
    if (!doc && linked && (await isPathLinked(mountPointId as string, path))) {
      heldByUpload.add(path);
      files.push({ path, keystone, present: true, parses: false, error: HELD_BY_UPLOAD });
      continue;
    }
    if (!doc) {
      files.push({ path, keystone, present: false, parses: null });
      continue;
    }
    const error = parseError(path, doc.content ?? '', ctx);
    files.push(error === null ? { path, keystone, present: true, parses: true } : { path, keystone, present: true, parses: false, error });
  }

  // What the repair can put right: an absent seedable file, and an upload over
  // `properties.json`, which it renames aside before it seeds.
  const repairable = linked
    ? files
        .filter((f) =>
          f.present
            ? f.path === CHARACTER_PROPERTIES_JSON_PATH && heldByUpload.has(f.path)
            : (SEEDABLE as readonly string[]).includes(f.path))
        .map((f) => f.path)
    : [...SEEDABLE];

  const anchor = files.find((f) => f.path === CHARACTER_VAULT_ANCHOR_PATH)!;
  const health: CharacterVaultHealth = {
    characterId: row.id,
    mountPointId,
    linked,
    readable: linked && anchor.present && anchor.parses === true,
    files,
    repairable,
    needsAttention: files.filter((f) => f.parses === false && !repairable.includes(f.path)).map((f) => f.path),
  };
  logger.debug('[CharacterVault] Vault health inspected', {
    characterId: row.id,
    mountPointId,
    linked,
    readable: health.readable,
    repairable: health.repairable,
    needsAttention: health.needsAttention,
    heldByUpload: [...heldByUpload],
  });
  return health;
}

/**
 * Seed what is absent and may be seeded; write nothing else. A character with
 * no vault at all gets a scaffolded one. Returns the paths written and the
 * health afterwards.
 */
export async function repairCharacterVault(
  row: CharacterRow,
): Promise<{ seeded: string[]; health: CharacterVaultHealth }> {
  if (row.archivedAt) {
    throw new Error(`Character ${row.id} is archived; rehydrate it before repairing its vault`);
  }
  const before = await inspectCharacterVault(row);
  const seeded: string[] = [];
  let current = row;

  if (!before.linked) {
    const ensured = await ensureCharacterVault({ ...row, characterDocumentMountPointId: null });
    current = { ...row, characterDocumentMountPointId: ensured.mountPointId };
    seeded.push(...(ensured.created ? CHARACTER_VAULT_FILE_PATHS : []));
    logger.warn('[CharacterVault] Repair provisioned a vault for a character that had none', {
      characterId: row.id,
      mountPointId: ensured.mountPointId,
      created: ensured.created,
      adopted: ensured.adopted ?? false,
    });
  } else {
    const mountPointId = row.characterDocumentMountPointId as string;
    if (await ensureCharacterPropertiesFile(mountPointId)) seeded.push(CHARACTER_PROPERTIES_JSON_PATH);
    if (await ensureCharacterMetadataFile(mountPointId)) seeded.push(CHARACTER_METADATA_JSON_PATH);
  }

  const health = await inspectCharacterVault(current);
  logger.info('[CharacterVault] Vault repaired', {
    characterId: row.id,
    seeded,
    stillNeedsAttention: health.needsAttention,
  });
  return { seeded, health };
}
