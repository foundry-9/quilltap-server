/**
 * Character archive: pack a character into a `.qtap` bundle, commit a
 * tombstone, and **prune the vault in place** (§4.2a of the archive spec).
 *
 * Operator-only — no tool, no job, no sweep.
 *
 * Archiving does NOT delete the character's vault. It keeps the ten
 * managed-field documents, the avatar blob(s) and their link rows, and the
 * wardrobe — so a tombstone is still a readable character page and every id
 * old chats reference keeps resolving — and moves everything heavy (photos,
 * `Mail/`, conversation summaries, the character's own memories, and the
 * chunks of everything deleted) into the bundle before deleting it.
 *
 * **Ordering is chosen for crash-safety**, because the main DB and the mount
 * index cannot share a transaction:
 *
 * 1. Write the bundle to `files/<archiveFileId>/character-archive.qtap` with
 *    its `bundle.json` sidecar (lib/characters/archive-bundles), encrypted
 *    under the instance passphrase (§4.2c — never the pepper; see
 *    lib/characters/archive-crypto).
 * 2. Verify it by decrypting and reading back the ciphertext that will be
 *    persisted — a hard gate before anything is deleted.
 * 3. Commit the tombstone in one main-DB write: `archivedAt` + `archiveFileId`,
 *    null the default-* FKs; then park the chat seats at absent, each
 *    remembering the status it held (a removed seat stays removed). Deliberately NOT
 *    touched: `characterDocumentMountPointId` (the vault survives),
 *    `defaultImageId` and `avatarOverrides` (they point at blobs the prune
 *    keeps — nulling them is what took the face off old messages).
 * 4. Prune (idempotent, re-runnable): own memories, the vector store, then
 *    every vault link outside the keep-set, through the document-store delete
 *    paths so link-group orphan GC runs. **Only what the bundle carries** is
 *    pruned — the memory ids and link ids captured in the verified bundle
 *    (#675). A memory or vault document written after the snapshot (a
 *    memory extraction batch landing mid-archive) is in no bundle, so it
 *    survives rather than being deleted unrecoverably. Admission refuses new
 *    memories for a holder once `archivedAt` is set (parent side,
 *    `lib/memory/admission/admit.ts`).
 *
 * A failure before the tombstone is committed removes the bundle and leaves the
 * character fully live. An error from the commit itself does not say whether it
 * stood, so the row is asked (`commitTombstone`), and a bundle that a character
 * holds, or may hold, is never removed. A failure during step 4 reports
 * `pruneComplete: false`; calling `archiveCharacter` again re-runs the prune
 * only and never rewrites the bundle. Because the prune is a delete-set rather than a teardown, re-running
 * it is naturally idempotent — anything already gone stays gone, and the
 * keep-set is never a candidate.
 *
 * Untouched, by design: chats, messages, annotations, group membership,
 * project rosters, and *other* characters' memories about this one.
 */

import { createHash, randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import {
  ArchiveFormatError,
  ArchiveIntegrityError,
  ArchivePassphraseMismatchError,
  encryptArchive,
  decryptArchive,
  isEncryptedArchive,
  resolveArchivePassphrase,
} from '@/lib/characters/archive-crypto';
import { describeOmitted } from '@/lib/export/left-out';
import { createNdjsonStream } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { readNdjsonLines } from '@/lib/import/ndjson-reader';
import { executeImport } from '@/lib/import/quilltap-import/execute';
import { reindexLinks } from '@/lib/mount-index/reindex';
import { guardStoreWrite, storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { namedFiles } from '@/lib/mount-index/file-op-error';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { publishMountChange } from '@/lib/mount-index/realtime';
import { writingThrough } from '@/lib/mount-index/write-through';
import type { StoreWriteVerb } from '@/lib/mount-index/capabilities';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { retireMemories } from '@/lib/memory/retire';
import { memoryIndex } from '@/lib/memory/index-store';
import { restoreStrippedMemories } from '@/lib/memory/restore-stripped';
import { CHARACTER_INVENTORY_FOLDER, CHARACTER_WARDROBE_FOLDER } from '@/lib/mount-index/character-vault';
import { CHARACTER_VAULT_KEEP_PATHS } from '@/lib/characters/vault/layout';
import type { CharacterRow } from '@/lib/schemas/character.types';
import type { ChatParticipantBase } from '@/lib/schemas/chat.types';
import { isTextDocumentFileType } from '@/lib/schemas/mount-index.types';
import type { CharacterArchivedResponse, CharacterRehydratedResponse } from '@/lib/api/contract/responses/characters';
import { getErrorMessage } from '@/lib/error-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { runDetached, RunStoppedError, throwIfRunStopped } from '@/lib/process/stoppable-runs';
import { yieldToEventLoop } from '@/lib/utils/sleep';
import {
  ARCHIVE_BUNDLE_FILENAME,
  ARCHIVE_BUNDLE_MIME_TYPE,
  type ArchiveBundleSidecar,
  deleteArchiveBundle,
  listArchiveBundleIds,
  readArchiveBundleBytes,
  readArchiveSidecar,
  writeArchiveBundleBytes,
  writeArchiveSidecar,
} from '@/lib/characters/archive-bundles';
import { makeWokenMemoryRepairDue, runWokenMemoryRepair, type DueWokenMemoryRepair } from './woken-memory-marker';
import { stillThere } from '@/lib/database/repository-errors';

/**
 * What an archive and a rehydrate answer. The route sends them as they are, so
 * the shapes are the API contract's (`lib/api/contract/responses/characters.ts`).
 */
export type ArchiveCharacterResult = CharacterArchivedResponse;
export type RehydrateCharacterResult = CharacterRehydratedResponse;

/**
 * Thrown when the restore cannot run or did not complete: the bundle file is
 * missing from disk (or has no `bundle.json`), or the bundle import reported failure. The
 * character is left archived with the bundle untouched (§6 failure semantics),
 * so fixing the cause and re-running is always safe.
 */
export class CharacterRehydrationError extends Error {
  /** `sentence` is the whole message, for a refusal the person can do something about. */
  constructor(characterId: string, detail: string, sentence?: string) {
    super(sentence ?? `Character ${characterId} cannot be rehydrated: ${detail}`);
    this.name = 'CharacterRehydrationError';
  }
}

/** Thrown when the bundle we just wrote does not match the live character. */
export class ArchiveVerificationError extends Error {
  constructor(detail: string) {
    super(`Archive bundle verification failed: ${detail}`);
    this.name = 'ArchiveVerificationError';
  }
}

/**
 * The §4.2a keep-set: vault paths that survive the prune. The ten managed-field
 * documents, plus everything under `Wardrobe/` and `Inventory/` (checked by
 * prefix, not listed here — an archived character's Inventory instances must
 * stay countable as an archetype's dependents). Avatar links are kept by id, not path — see the prune.
 */
/** Vault folders kept whole, with everything beneath them. */
const KEPT_FOLDERS: readonly string[] = [CHARACTER_WARDROBE_FOLDER, CHARACTER_INVENTORY_FOLDER];

const KEPT_MANAGED_PATHS = new Set(CHARACTER_VAULT_KEEP_PATHS.map((p) => p.toLowerCase()));

/** Whether a path, or a folder's with a slash behind it, is in one of them. */
const isInKeptFolder = (path: string): boolean => KEPT_FOLDERS.some((folder) => path.toLowerCase().startsWith(`${folder.toLowerCase()}/`));

/** Which files of a character's vault an archive leaves there. */
async function linksKept(
  character: Pick<CharacterRow, 'id' | 'defaultImageId' | 'avatarOverrides'>,
  mountPointId: string,
): Promise<(link: { id: string; relativePath: string }) => boolean> {
  const { avatarTimeline, disguiseTimeline } = getRepositories();
  const keptLinkIds = new Set<string>();
  if (character.defaultImageId) keptLinkIds.add(character.defaultImageId);
  for (const override of character.avatarOverrides ?? []) {
    if (override.imageId) keptLinkIds.add(override.imageId);
  }
  // Every face a chat has drawn this character with — each per-chat avatar
  // the timeline recorded, and each disguise portrait in the ledger's
  // snapshots (a `Disguises/` image included) — so old bubbles keep theirs.
  const timelineImageIds = await avatarTimeline.findImageIdsForCharacter(character.id);
  const disguisePortraitIds = await disguiseTimeline.findPortraitImageIdsFor(character.id, mountPointId);
  for (const id of [...timelineImageIds, ...disguisePortraitIds]) keptLinkIds.add(id);
  logger.debug('An archive keeps the images chats still draw', {
    characterId: character.id,
    timelineImages: timelineImageIds.length,
    disguisePortraits: disguisePortraitIds.length,
  });
  return (link) => keptLinkIds.has(link.id) || KEPT_MANAGED_PATHS.has(link.relativePath.toLowerCase()) || isInKeptFolder(link.relativePath);
}

/** What an archive had left in the vault and is not there when the character is to wake. */
interface GoneFromVault {
  mountPointId: string;
  files: Array<{ linkId?: string | null; relativePath: string }>;
  folders: string[];
}

/** Null for a character without a vault, whose bundle brings all of it. */
async function goneFromVault(
  character: Pick<CharacterRow, 'id' | 'defaultImageId' | 'avatarOverrides' | 'characterDocumentMountPointId'>,
  data: ExportData['data'],
): Promise<GoneFromVault | null> {
  const mountPointId = character.characterDocumentMountPointId;
  const { docMountFileLinks, docMountFolders, docMountPoints } = getRepositories();
  if (!mountPointId || !(await docMountPoints.findById(mountPointId))) return null;
  const isKept = await linksKept(character, mountPointId);
  const links = await docMountFileLinks.findByMountPointId(mountPointId);
  const isThere = filesIn(links);
  const paths = new Set((await docMountFolders.findByMountPointId(mountPointId)).map(({ path }) => foldStorePath(path)));
  const bundled = data as { documents?: GoneFromVault['files']; blobs?: GoneFromVault['files']; folders?: Array<{ path: string }> };
  return {
    mountPointId,
    files: [...bundled.documents ?? [], ...bundled.blobs ?? []]
      .filter(({ linkId, relativePath }) => isKept({ id: linkId ?? '', relativePath }) && !isThere({ linkId, relativePath })),
    folders: (bundled.folders ?? []).map(({ path }) => path).filter((path) => isInKeptFolder(path) && !paths.has(foldStorePath(path))),
  };
}

/** Whether a file of a bundle is among these links: by its id, or by its path in a bundle that has no ids. */
function filesIn(links: ReadonlyArray<{ id: string; relativePath: string }>) {
  const ids = new Set(links.map(({ id }) => id));
  const paths = new Set(links.map(({ relativePath }) => foldStorePath(relativePath)));
  return ({ linkId, relativePath }: { linkId?: string | null; relativePath: string }) => (linkId ? ids.has(linkId) : paths.has(foldStorePath(relativePath)));
}

/** Says which of those the wake brought back. What a person had moved to another store is not among them: the import says that. */
async function broughtBackWarnings(gone: GoneFromVault | null): Promise<string[]> {
  if (!gone || gone.files.length + gone.folders.length === 0) return [];
  const { docMountFileLinks, docMountFolders } = getRepositories();
  let links: Array<{ id: string; relativePath: string }>;
  let folders: Array<{ path: string }>;
  try {
    [links, folders] = await withStrictRepositoryFailures(() => Promise.all([
      docMountFileLinks.findByMountPointId(gone.mountPointId), docMountFolders.findByMountPointId(gone.mountPointId),
    ]));
  } catch (error) {
    logger.warn('The wake is done, but what it brought back could not be listed', { mountPointId: gone.mountPointId, error: getErrorMessage(error) });
    return ['Some files that were no longer in the character\'s document store may have been brought back from the archive. Which ones could not be read.'];
  }
  const isThere = filesIn(links);
  const files = [...new Set(gone.files.filter(isThere).map(({ relativePath }) => relativePath))];
  const made = new Set(folders.map(({ path }) => foldStorePath(path)));
  const empty = gone.folders.filter((path) => made.has(foldStorePath(path))
    && !links.some(({ relativePath }) => foldStorePath(relativePath).startsWith(`${foldStorePath(path)}/`)));
  logger.debug('A wake brought back what was no longer in the vault', { mountPointId: gone.mountPointId, files: files.length, emptyFolders: empty.length });
  const said = [
    ...(files.length > 0 ? [`Brought back from the archive, although no longer in the character's document store: ${namedFiles(files)}. If you had moved ${files.length > 1 ? 'one of them' : 'it'} to a store that is a folder on disk, there are two of it now.`] : []),
    ...(empty.length > 0 ? [`Brought back as ${empty.length > 1 ? 'empty folders' : 'an empty folder'}: ${namedFiles(empty)}.`] : []),
  ];
  return said.length > 0 ? [said.join(' ')] : [];
}

export async function archiveCharacter(
  userId: string,
  characterId: string
): Promise<ArchiveCharacterResult> {
  const repos = getRepositories();
  const character = await repos.characters.findById(characterId);
  if (!character) {
    throw new Error(`Character ${characterId} not found`);
  }

  // Before the bundle is written: the prune deletes from the vault.
  await guardVault(character, 'delete', 'archiveCharacter');

  // Already archived: a previous run committed the tombstone and then failed
  // (or was killed) partway through the prune. Re-run the prune; never rewrite
  // the bundle, and never touch the tombstone fields again.
  if (character.archivedAt) {
    logger.info('Character already archived; re-running the prune only', { characterId });
    const bundled = await readBundledIds(characterId, character.archiveFileId ?? null);
    const pruneComplete = bundled ? await pruneArchivedCharacterState(characterId, bundled) : false;
    return {
      archived: true,
      archiveFileId: character.archiveFileId ?? null,
      pruneComplete,
    };
  }

  const memories = await repos.memories.findByCharacterId(characterId);
  const mountPointId = character.characterDocumentMountPointId ?? null;

  // Resolve the encryption passphrase up front (§4.2c) — a named failure here
  // beats discovering it after the export has already streamed.
  const passphrase = resolveArchivePassphrase();

  const bundle = await createArchiveBundle(characterId, passphrase);
  await verifyArchiveBundle(bundle, {
    characterId,
    expectedMemoryCount: memories.length,
    mountPointId,
  });

  const archiveFileId = await writeArchiveBundle(bundle);
  await commitTombstone(characterId, archiveFileId);

  // From here on the character is archived, and nothing that fails takes the bundle.
  // The vault takes nothing new, and a page that shows it has to know.
  if (mountPointId) publishMountChange(mountPointId);

  // Seats are parked only once the tombstone is committed, so a failed
  // commit leaves every chat exactly as it was.
  await parkCharacterSeats(characterId);

  const pruneComplete = await pruneArchivedCharacterState(characterId, bundledIdsOf(bundle.exportData));

  return { archived: true, archiveFileId, pruneComplete };
}

/**
 * The commit. Note what is NOT in the patch: characterDocumentMountPointId (the
 * vault survives the archive), defaultImageId and avatarOverrides (they
 * point at blobs the prune keeps — old messages keep their faces).
 *
 * `update` can write the row and throw all the same, for it then reads the
 * vault again. So after a throw the characters are asked who holds the bundle.
 * A holder means that the commit stood, and this returns. Only the answer that
 * nobody does discards the bundle; when they cannot be read, it stays.
 *
 * @throws what the update threw, unless the commit stood
 */
async function commitTombstone(characterId: string, archiveFileId: string): Promise<void> {
  const { characters } = getRepositories();
  try {
    stillThere(await characters.update(characterId, {
      archivedAt: new Date().toISOString(),
      archiveFileId,
      defaultPartnerId: null,
      defaultConnectionProfileId: null,
      defaultImageProfileId: null,
    } as never), 'The character');
    logger.debug('Committed the tombstone of an archived character', { characterId, archiveFileId });
  } catch (error) {
    let holder: { id: string } | null;
    try {
      holder = await characters.findArchiveHolder(archiveFileId);
    } catch (readFailure) {
      logger.warn('The archive failed, and whether the character holds its bundle cannot be read; the bundle is kept', {
        characterId,
        archiveFileId,
        error: getErrorMessage(error),
        readFailure: getErrorMessage(readFailure),
      });
      throw error;
    }
    if (!holder) {
      await discardWrittenBundle(archiveFileId);
      throw error;
    }
    logger.warn('The tombstone was committed although its update failed; the archive goes on', {
      characterId,
      archiveFileId,
      error: getErrorMessage(error),
    });
  }
}

/**
 * Bring an archived character back (WP B4 / spec §6).
 *
 * §4.2a made this "restore the pruned material back into a mount that still
 * exists", not "import a bundle into empty space": the mount point, the ten
 * managed documents, the avatar and the wardrobe never left, and everything
 * the prune deleted comes back at its original ids.
 *
 * 1. Load the bundle from `archiveFileId`, decrypt it (§4.2c — a wrong
 *    passphrase reports the "predates your passphrase change" diagnosis, not a
 *    GCM failure), and verify the plaintext against the digest its
 *    `bundle.json` sidecar records.
 * 2. Import it with `preserveIds` in **skip-if-present** mode: an id already
 *    present inside this character's own vault (the whole keep-set, by
 *    construction) is skipped; an id living anywhere else still refuses
 *    atomically. The import is additive and id-preserving, so a partial
 *    restore re-run skips what the first pass already put back.
 * 3. Clear `archivedAt` (the single-key patch the §4.4 guard sanctions), then
 *    — on the now-live row — `archiveFileId` and any pre-revision
 *    `archivedAvatarFileId` (a 4.17 migration nulled the column and left the
 *    thumbnail a stray, so there is nothing else to remove).
 * 4. Give each parked chat seat back the status it held before the archive
 *    (a seat from an older archive, with no record, comes back active), re-chunk the restored text
 *    documents, and enqueue embedding jobs. Restored memories were already
 *    enqueued by the import itself.
 *
 * Any failure before step 3's clear throws and leaves the character archived
 * with the bundle intact. The bundle stays on disk afterwards (cheap
 * insurance); the UI offers its deletion.
 *
 * A tombstone with no bundle (nothing was ever packed, so nothing was pruned)
 * is simply un-flagged.
 */
export async function rehydrateCharacter(
  userId: string,
  characterId: string
): Promise<RehydrateCharacterResult> {
  const repos = getRepositories();
  const character = await repos.characters.findById(characterId);
  if (!character) {
    throw new Error(`Character ${characterId} not found`);
  }

  if (!character.archivedAt) {
    throw new Error(`Character ${characterId} is not archived`);
  }

  // The vault of an archived character takes nothing new, so the wake says what it
  // is, and for this vault alone. Whatever else writes to it meanwhile is refused
  // until the character is awake.
  const vaultId = character.characterDocumentMountPointId ?? null;
  const waking = <T>(work: () => Promise<T>): Promise<T> => writingThrough('wake', work, (id) => id === vaultId);

  // Before anything is read back: the bundle's files go into the vault.
  await waking(() => guardVault(character, 'write', 'rehydrateCharacter'));

  const archiveFileId = character.archiveFileId ?? null;
  let restored: RehydrateCharacterResult['restored'];
  let warnings: string[] = [];

  if (archiveFileId) {
    const outcome = await waking(() => restoreArchiveBundle(userId, characterId, character, archiveFileId));
    restored = outcome.restored;
    warnings = outcome.warnings;
  }

  // Before the commit, so that a server stopped at any point after it looks at
  // this character at its next start.
  const repairDue = archiveFileId ? wokenMemoryRepairDue(characterId) : undefined;

  // The commit. The §4.4 guard sanctions exactly one patch on an archived
  // row — { archivedAt: null } alone — so the pointer cleanup rides second.
  stillThere(await repos.characters.update(characterId, { archivedAt: null } as never), 'The character');
  if (vaultId) publishMountChange(vaultId);

  const followUp: Record<string, null> = {};
  if (archiveFileId) followUp.archiveFileId = null;
  if (character.archivedAvatarFileId) followUp.archivedAvatarFileId = null;
  if (Object.keys(followUp).length > 0) {
    stillThere(await repos.characters.update(characterId, followUp as never), 'The character');
  }

  await restoreCharacterSeats(characterId);

  // The bundle just read may have been made of memories that an earlier wake had
  // stripped, and the one-time pass left this character out while asleep. Behind
  // the answer: every other bundle on disk is opened to see whose it is.
  if (archiveFileId) {
    runDetached('woken-memories-after-wake', () =>
      runWokenMemoryRepair(() => repairWokenMemories({ characterId, besides: archiveFileId }), repairDue));
  }

  // Re-chunk + re-embed the restored vault content (§6 step 5). Non-fatal:
  // the boot reconcile sweep is the backstop, and the character is already
  // live either way.
  if (archiveFileId && character.characterDocumentMountPointId) {
    await rechunkAndEmbedVault(characterId, character.characterDocumentMountPointId);
  }

  logger.info('Character rehydrated from archive', {
    characterId,
    archiveBundleFileId: archiveFileId,
    restored,
    warningCount: warnings.length,
  });

  return {
    rehydrated: true,
    archived: false,
    archiveBundleFileId: archiveFileId,
    ...(restored ? { restored } : {}),
    warnings,
  };
}

/**
 * §6 steps 1–3: load, decrypt, verify, and import the bundle. Throws on any
 * failure, leaving the character archived and the bundle untouched.
 */
async function restoreArchiveBundle(
  userId: string,
  characterId: string,
  character: Pick<CharacterRow, 'characterDocumentMountPointId' | 'defaultImageId' | 'avatarOverrides'>,
  archiveFileId: string
): Promise<{ restored: NonNullable<RehydrateCharacterResult['restored']>; warnings: string[] }> {
  const sidecar = await readArchiveSidecar(archiveFileId);
  const raw = sidecar ? await readArchiveBundleBytes(archiveFileId) : null;
  logger.debug('Loaded archive bundle for rehydrate', {
    characterId,
    archiveFileId,
    hasSidecar: !!sidecar,
    bytes: raw?.length ?? null,
  });
  if (!sidecar || !raw) {
    throw new CharacterRehydrationError(
      characterId,
      `its archive bundle (${archiveFileId}) is missing from disk` +
        (sidecar ? '' : ' or has no bundle.json record') +
        '. If the bundle is gone for good, the pruned material is unrecoverable; delete the character to let them go.'
    );
  }

  const { exportData, warnings: bundleWarnings } = await openArchiveBundle(sidecar, raw, characterId);

  // A vault that cannot be read is not an empty one: the wake stops here, and can be run again.
  const gone = await withStrictRepositoryFailures(() => goneFromVault({ ...character, id: characterId }, exportData.data));
  const result = await executeImport(userId, exportData, {
    conflictStrategy: 'skip',
    includeMemories: true,
    includeRelatedEntities: false,
    preserveIds: true,
    preserveIdsMode: {
      mode: 'skip-if-present',
      targetCharacterId: characterId,
      targetVaultMountPointId: character.characterDocumentMountPointId ?? null,
    },
    dates: 'kept',
  });

  if (!result.success) {
    // Failing before the tombstone clear is the whole contract (§6): the
    // character stays archived, the bundle stays put, and because the import
    // is additive at preserved ids a re-run skips whatever did land.
    const detail = result.warnings.length > 0 ? result.warnings.join('; ') : 'unknown import error';
    // Say "rehydrate" in the log. The importer's own warning names only the
    // import module, so a failed rehydrate otherwise leaves no log line that
    // grepping for the operation would ever find.
    logger.error('Rehydrate failed: the archive bundle import was refused', {
      characterId,
      archiveFileId,
      detail,
    });
    throw new CharacterRehydrationError(characterId, `the bundle import failed: ${detail}`, result.refusal);
  }

  return {
    restored: {
      memories: result.imported.memories ?? 0,
      documents: result.imported.documentStoreDocuments ?? 0,
      blobs: result.imported.documentStoreBlobs ?? 0,
    },
    warnings: [...bundleWarnings, ...result.warnings, ...(await broughtBackWarnings(gone))],
  };
}

/**
 * Decrypt a bundle, check it against its record, and read it. Throws when it is
 * damaged, is locked by another passphrase, or is not a whole archive of one
 * character: of `characterId`, when the caller knows whose it should be.
 */
async function openArchiveBundle(
  sidecar: ArchiveBundleSidecar,
  raw: Buffer,
  characterId?: string,
): Promise<{ exportData: ExportData; characterId: string; warnings: string[] }> {
  const archiveFileId = sidecar.id;
  // §4.2c: bundles written since the encryption revision carry the QTAPARC1
  // magic; a pre-encryption bundle is plaintext NDJSON and passes through.
  // decryptArchive resolves the instance passphrase itself and diagnoses a
  // wrong one as ArchivePassphraseMismatchError ("predates your passphrase
  // change") via the header's key hash, before touching the ciphertext.
  const plaintext = isEncryptedArchive(raw) ? decryptArchive(raw) : raw;

  // The sidecar's sha256 is the plaintext digest (§4.2d) — the one check
  // that survives re-encryption and actually verifies content.
  const digest = createHash('sha256').update(plaintext).digest('hex');
  const clobberWarnings: string[] = [];
  if (digest !== sidecar.sha256) {
    // Bug 69 self-heal. Until the file watcher learned to leave content
    // digests alone, it re-derived this row's sha256 from the encrypted bytes
    // seconds after the archive was written, and every rehydrate afterwards
    // failed here. If the recorded digest is exactly the digest of the file as
    // stored, the bundle is intact and the ROW is what was damaged: repair it
    // and carry on. Any other mismatch is a genuinely corrupt bundle. (A
    // bundle whose row was so damaged carries the damage into the sidecar
    // the 4.17 migration wrote from it, so the repair still applies.)
    const storedDigest = createHash('sha256').update(raw).digest('hex');
    if (sidecar.sha256 !== storedDigest) {
      throw new ArchiveVerificationError(
        `the bundle's decrypted content does not match its recorded digest (expected ${sidecar.sha256}, got ${digest}) — the bundle is corrupt`
      );
    }
    logger.warn('Repairing an archive sidecar whose plaintext digest was overwritten with the ciphertext digest (bug 69)', {
      characterId,
      archiveFileId,
      recordedDigest: sidecar.sha256.slice(0, 12) + '...',
      plaintextDigest: digest.slice(0, 12) + '...',
    });
    clobberWarnings.push(
      "The bundle's recorded digest had been overwritten with the digest of its encrypted bytes; " +
        'the contents verified against the file as stored, and the record has been repaired.'
    );
    try {
      await writeArchiveSidecar({ ...sidecar, sha256: digest, updatedAt: new Date().toISOString() });
    } catch (error) {
      logger.warn('Failed to repair the archive sidecar digest; the rehydrate continues', {
        characterId,
        archiveFileId,
        error: getErrorMessage(error),
      });
    }
  }

  const exportData = await assembleExportFromStream(
    readNdjsonLines(bufferToByteStream(plaintext))
  );

  const manifest = exportData.manifest;
  if (manifest?.format !== 'quilltap-export' || manifest?.settings?.preserveIds !== true) {
    throw new ArchiveVerificationError(
      'the bundle is not a preserve-ids character archive — its manifest is missing or was written without preserveIds'
    );
  }

  const data = exportData.data;
  const characters = (data && 'characters' in data ? data.characters : undefined) ?? [];
  if (characters.length !== 1 || !characters[0]?.id || (characterId !== undefined && characters[0].id !== characterId)) {
    throw new ArchiveVerificationError(
      `the bundle does not carry ${characterId === undefined ? 'one character' : `character ${characterId}`} (it holds ${characters.length} character record(s))`
    );
  }

  return { exportData, characterId: characters[0].id, warnings: clobberWarnings };
}

/** Note that a wake is owed the repair. A marker that cannot be cleared does not stop the wake. */
function wokenMemoryRepairDue(characterId: string): DueWokenMemoryRepair | undefined {
  try {
    return makeWokenMemoryRepairDue();
  } catch (error) {
    logger.warn('Could not note that a woken character\'s memories are due a repair', { characterId, error: getErrorMessage(error) });
    return undefined;
  }
}

/** What {@link repairWokenMemories} did. */
export interface WokenMemoryRepairResult {
  /** Bundles of a character who is awake. */
  bundles: number;
  /** Memories changed. */
  repaired: number;
  /** Bundles that are gone, damaged or locked by another passphrase. */
  unreadable: number;
  /** Bundles passed over for a reason that may not hold next time. */
  failed: number;
}

/** A bundle that will read no better next time, as against one that could not be read now. */
const isUnreadableBundle = (error: unknown): boolean =>
  error instanceof ArchiveVerificationError || error instanceof ArchivePassphraseMismatchError ||
  error instanceof ArchiveIntegrityError || error instanceof ArchiveFormatError;

/**
 * Give the memories that a wake stripped before 5.1 their chat, project, subject
 * and dates back, from the bundles still on disk (#1187 stopped the stripping;
 * it did not mend what had been stripped). A wake clears
 * `characters.archiveFileId`, so a bundle is matched by the character inside it.
 * A bundle whose character is asleep or gone is passed over, and so is one that
 * cannot be read. What a row is given back is
 * `memories.restoreStrippedFields`'s to decide; a second run changes nothing.
 *
 * Bundles are read one at a time, for each is decrypted whole, as a wake does,
 * and newest first: a character may have several, and the newest holds what was
 * changed between two wakes. An older one then fills in only what is still empty.
 *
 * @param only - `characterId`: that character's bundles only; `besides`: a
 *   bundle not to read
 * @throws when the folder of bundles cannot be listed
 */
export async function repairWokenMemories(
  only: { characterId?: string; besides?: string } = {},
): Promise<WokenMemoryRepairResult> {
  const result: WokenMemoryRepairResult = { bundles: 0, repaired: 0, unreadable: 0, failed: 0 };
  const passedOver = (archiveFileId: string, error: unknown) => {
    if (error instanceof RunStoppedError) throw error;
    if (isUnreadableBundle(error)) result.unreadable++;
    else result.failed++;
    logger.warn('Archive bundle passed over in the repair of woken memories', { archiveFileId, error: getErrorMessage(error) });
  };

  const sidecars: ArchiveBundleSidecar[] = [];
  for (const id of await listArchiveBundleIds()) {
    if (id === only.besides) continue;
    try {
      const sidecar = await readArchiveSidecar(id);
      // Null: not a bundle's folder, or one with no record to check it against.
      if (sidecar) sidecars.push(sidecar);
    } catch (error) {
      passedOver(id, error);
    }
  }
  sidecars.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  logger.debug('Looking for woken memories to repair from archive bundles', { bundles: sidecars.length, ...only });

  for (const sidecar of sidecars) {
    const archiveFileId = sidecar.id;
    throwIfRunStopped();
    await yieldToEventLoop();
    try {
      const raw = await readArchiveBundleBytes(archiveFileId);
      if (!raw) {
        result.unreadable++;
        logger.info('Archive bundle passed over: its bytes are gone', { archiveFileId });
        continue;
      }
      const { exportData, characterId } = await openArchiveBundle(sidecar, raw);
      if (only.characterId !== undefined && characterId !== only.characterId) continue;
      const character = await withStrictRepositoryFailures(() => getRepositories().characters.findByIdRaw(characterId));
      if (!character || character.archivedAt) {
        logger.debug('Archive bundle passed over: its character is not awake here', { archiveFileId, characterId, asleep: !!character });
        continue;
      }
      result.bundles++;
      const memories = ('memories' in exportData.data ? exportData.data.memories : undefined) ?? [];
      const repaired = await restoreStrippedMemories(characterId, memories);
      result.repaired += repaired;
      logger.info('Compared a woken character\'s memories with the archive bundle', {
        archiveFileId, characterId, bundled: memories.length, repaired,
      });
    } catch (error) {
      passedOver(archiveFileId, error);
    }
  }
  return result;
}

/**
 * What a bundle carries, by id: the prune's whole delete-set is drawn from
 * here (#675), never from a fresh read of the live rows, so nothing written
 * after the bundle's snapshot is deleted without being in it.
 */
interface BundledIds {
  memoryIds: ReadonlySet<string>;
  linkIds: ReadonlySet<string>;
  /** Vault paths (lower-cased) of bundled records that carry no link id (older writers). */
  pathsWithoutLinkId: ReadonlySet<string>;
}

type ExportData = Awaited<ReturnType<typeof assembleExportFromStream>>;

function bundledIdsOf(exportData: ExportData): BundledIds {
  const data = exportData.data as Record<string, unknown> | undefined;
  const list = (key: string): Array<Record<string, unknown>> => {
    const value = data?.[key];
    return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
  };
  const memoryIds = new Set<string>();
  for (const memory of list('memories')) {
    if (typeof memory.id === 'string') memoryIds.add(memory.id);
  }
  const linkIds = new Set<string>();
  const pathsWithoutLinkId = new Set<string>();
  for (const record of [...list('documents'), ...list('blobs')]) {
    if (typeof record.linkId === 'string' && record.linkId.length > 0) linkIds.add(record.linkId);
    else if (typeof record.relativePath === 'string') pathsWithoutLinkId.add(record.relativePath.toLowerCase());
  }
  logger.debug('Archive bundle carries', {
    memories: memoryIds.size,
    links: linkIds.size,
    pathsWithoutLinkId: pathsWithoutLinkId.size,
  });
  return { memoryIds, linkIds, pathsWithoutLinkId };
}

/**
 * Re-running the prune of an archived character: read back what its bundle
 * carries. No bundle means nothing was packed, so nothing may be pruned (an
 * empty delete-set). A bundle that cannot be read answers null: the prune
 * cannot know what is safe to delete, so it does not run.
 */
async function readBundledIds(characterId: string, archiveFileId: string | null): Promise<BundledIds | null> {
  if (!archiveFileId) {
    logger.debug('Archived character has no bundle; the prune has nothing it may delete', { characterId });
    return { memoryIds: new Set(), linkIds: new Set(), pathsWithoutLinkId: new Set() };
  }
  try {
    const raw = await readArchiveBundleBytes(archiveFileId);
    if (!raw) {
      logger.warn('Archive prune not re-run: the bundle is missing from disk', { characterId, archiveFileId });
      return null;
    }
    const plaintext = isEncryptedArchive(raw) ? decryptArchive(raw) : raw;
    const exportData = await assembleExportFromStream(readNdjsonLines(bufferToByteStream(plaintext)));
    return bundledIdsOf(exportData);
  } catch (error) {
    logger.warn('Archive prune not re-run: the bundle cannot be read', {
      characterId,
      archiveFileId,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/** Wrap a buffer as the single-chunk byte stream the NDJSON reader expects. */
function bufferToByteStream(buffer: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(buffer);
      controller.close();
    },
  });
}

/**
 * §6 step 5: restored documents, uploads and pictures come back with no chunks — `reindexLinks`
 * without `force` chunks exactly the links whose chunkCount is 0, leaving the
 * keep-set (which never lost its chunks) alone — then the embedding scheduler
 * enqueues jobs for every un-embedded chunk in the mount.
 */
async function rechunkAndEmbedVault(characterId: string, mountPointId: string): Promise<void> {
  const globalRepos = getRepositories();
  try {
    const mountPoint = await globalRepos.docMountPoints.findById(mountPointId);
    if (mountPoint) {
      await reindexLinks(mountPoint, {});
      await globalRepos.docMountPoints.refreshStats(mountPointId);
    }
    await enqueueEmbeddingJobsForMountPoint(mountPointId);
  } catch (error) {
    logger.warn('Failed to re-chunk or re-embed the rehydrated vault; the boot reconcile will catch up', {
      characterId,
      mountPointId,
      error: getErrorMessage(error),
    });
  }
}

interface ArchiveBundle {
  /** The NDJSON export in the clear — hashed, verified, never persisted. */
  plaintext: Buffer;
  /** What actually lands on disk (§4.2c). */
  encrypted: Buffer;
  exportData: Awaited<ReturnType<typeof assembleExportFromStream>>;
}

/**
 * Run the live characters export into a buffer, encrypt it (§4.2c), then
 * decrypt the ciphertext and read *that* back — so verification covers the
 * artifact that will actually be persisted, encryption round-trip included,
 * rather than what we meant to write.
 */
async function createArchiveBundle(
  characterId: string,
  passphrase: string
): Promise<ArchiveBundle> {
  const stream = createNdjsonStream({
    type: 'characters',
    scope: 'selected',
    selectedIds: [characterId],
    includeMemories: true,
    preserveIds: true,
  });

  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }

  const plaintext = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  const encrypted = encryptArchive(plaintext, passphrase);
  const roundTripped = decryptArchive(encrypted, passphrase);
  const exportData = await assembleExportFromStream(
    readNdjsonLines(bufferToByteStream(roundTripped))
  );

  return { plaintext, encrypted, exportData };
}

/**
 * The hard gate before anything is deleted (parent §11.1).
 *
 * Checks four things, in the order they'd betray a problem:
 *   - nothing was too damaged to go into the bundle (`omitted`);
 *   - the bundle carries the character and every one of its memories;
 *   - it carries the vault — mount point, text documents and blobs — matching
 *     what the live store actually holds;
 *   - the footer counts agree with the records that were parsed, so a bundle
 *     that under-reports itself can't slip through.
 *
 * Reading the bundle back also exercises the reader's own truncation checks:
 * a blob missing chunks throws before we get here.
 */
async function verifyArchiveBundle(
  bundle: ArchiveBundle,
  expected: { characterId: string; expectedMemoryCount: number; mountPointId: string | null }
): Promise<void> {
  const { manifest, data } = bundle.exportData;
  const counts = manifest?.counts ?? {};

  // The prune would delete what the bundle lacks, or strand it.
  if (manifest?.omitted?.length) {
    logger.warn('Archive refused: something was too damaged to pack', { characterId: expected.characterId, omitted: manifest.omitted });
    throw new ArchiveVerificationError(`some of the character was too damaged to pack: ${manifest.omitted.map(describeOmitted).join(', ')}`);
  }

  const parsed = data && 'characters' in data ? data : null;
  const characters = parsed?.characters ?? [];
  const memories = parsed?.memories ?? [];
  const mountPoints = (parsed as { mountPoints?: unknown[] } | null)?.mountPoints ?? [];
  const documents = (parsed as { documents?: unknown[] } | null)?.documents ?? [];
  const blobs = (parsed as { blobs?: unknown[] } | null)?.blobs ?? [];

  if (characters.length !== 1 || characters[0]?.id !== expected.characterId) {
    throw new ArchiveVerificationError(
      `expected exactly the character ${expected.characterId}, got ${characters.length} character record(s)`
    );
  }

  if (memories.length !== expected.expectedMemoryCount) {
    throw new ArchiveVerificationError(
      `memory count mismatch: bundle has ${memories.length}, character has ${expected.expectedMemoryCount}`
    );
  }

  // Footer honesty: the counts a reader will trust must match what is there.
  assertCount('characters', counts.characters, characters.length);
  assertCount('memories', counts.memories, memories.length);
  assertCount('documentStores', counts.documentStores, mountPoints.length);
  assertCount('documentStoreDocuments', counts.documentStoreDocuments, documents.length);
  assertCount('documentStoreBlobs', counts.documentStoreBlobs, blobs.length);

  if (!expected.mountPointId) {
    if (mountPoints.length !== 0) {
      throw new ArchiveVerificationError(
        `character has no vault but the bundle carries ${mountPoints.length} store(s)`
      );
    }
    return;
  }

  const live = await countLiveVault(expected.mountPointId);
  if (mountPoints.length !== 1) {
    throw new ArchiveVerificationError(
      `expected the character's vault in the bundle, got ${mountPoints.length} store(s)`
    );
  }
  if (documents.length !== live.documents) {
    throw new ArchiveVerificationError(
      `vault document count mismatch: bundle has ${documents.length}, vault has ${live.documents}`
    );
  }
  if (blobs.length !== live.blobs) {
    throw new ArchiveVerificationError(
      `vault blob count mismatch: bundle has ${blobs.length}, vault has ${live.blobs}`
    );
  }
}

function assertCount(label: string, reported: number | undefined, actual: number): void {
  if ((reported ?? 0) !== actual) {
    throw new ArchiveVerificationError(
      `footer count for ${label} says ${reported ?? 0}, bundle carries ${actual}`
    );
  }
}

/**
 * What the live vault holds, filtered the way the writer filters it: the
 * writer only emits `doc_mount_document` records for text file types and
 * everything else travels as a blob, so verification must apply the same
 * predicate or it compares against a total the bundle was never going to carry.
 */
async function countLiveVault(mountPointId: string): Promise<{ documents: number; blobs: number }> {
  const globalRepos = getRepositories();
  const documents = await globalRepos.docMountDocuments.findByMountPointId(mountPointId);
  const blobs = await globalRepos.docMountBlobs.listByMountPoint(mountPointId);
  return {
    documents: documents.filter((d) => isTextDocumentFileType(d.fileType)).length,
    blobs: blobs.length,
  };
}

/**
 * Write the encrypted bundle and its `bundle.json` sidecar under a fresh id
 * (refactor 4.17 file identity spec §5.7): no `files` row.
 *
 * The recorded sha256 is the digest of the **plaintext** bundle (§4.2d step
 * 1), not the ciphertext: this bundle is the only copy of an archived
 * character's pruned material, and the plaintext digest is what rehydration
 * verifies after decrypting — a ciphertext digest would change on every
 * re-encryption (passphrase change) and verify nothing about the content.
 * `size` is the real on-disk (encrypted) byte count.
 *
 * A failure part-way (bytes written, sidecar not) is rolled back.
 */
async function writeArchiveBundle(bundle: ArchiveBundle): Promise<string> {
  const sha256 = createHash('sha256').update(bundle.plaintext).digest('hex');
  const archiveFileId = randomUUID();
  const now = new Date().toISOString();

  try {
    await writeArchiveBundleBytes(archiveFileId, bundle.encrypted);
    await writeArchiveSidecar({
      id: archiveFileId,
      sha256,
      size: bundle.encrypted.length,
      originalFilename: `${now.replace(/[:.]/g, '-')}-${ARCHIVE_BUNDLE_FILENAME}`,
      mimeType: ARCHIVE_BUNDLE_MIME_TYPE,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    await discardWrittenBundle(archiveFileId);
    throw error;
  }

  logger.debug('Wrote archive bundle and sidecar', {
    archiveFileId,
    size: bundle.encrypted.length,
  });
  return archiveFileId;
}

/**
 * Roll back the bundle of a failed archive, which would otherwise pile up on
 * disk unnoticed. For a bundle that no character holds, and only for one.
 */
async function discardWrittenBundle(archiveFileId: string): Promise<void> {
  try {
    const removed = await deleteArchiveBundle(archiveFileId);
    logger.debug('Discarded an archive bundle after a failed archive attempt', { archiveFileId, removed });
  } catch (error) {
    logger.warn('Failed to discard an archive bundle after a failed archive attempt', {
      archiveFileId,
      error: getErrorMessage(error),
    });
  }
}

/**
 * The character's own seats: `CHARACTER` participants holding this character.
 * Best-effort, like both callers: a stubborn seat must not fail the archive
 * or the rehydrate, so failures are logged and swallowed.
 */
async function forEachCharacterSeat(
  characterId: string,
  label: string,
  visit: (chatId: string, participant: ChatParticipantBase) => Promise<unknown> | null,
): Promise<void> {
  const repos = getRepositories();
  try {
    const chats = await repos.chats.findByCharacterId(characterId);
    const results = await Promise.allSettled(
      chats.flatMap((chat) =>
        (chat.participants ?? [])
          .filter((participant) => participant.characterId === characterId && participant.type === 'CHARACTER')
          .map((participant) => visit(chat.id, participant))
          .filter((write): write is Promise<unknown> => write !== null),
      ),
    );
    const failed = results.filter((r) => r.status === 'rejected').length;
    logger.debug(`Character seats ${label}`, { characterId, seats: results.length, failed });
  } catch (error) {
    logger.warn(`Failed to ${label === 'parked' ? 'park character seats during archive' : 'restore character seats during rehydrate'}`, {
      characterId,
      error: getErrorMessage(error),
    });
  }
}

/**
 * Archive (§4.4): every seat the character holds is parked at `absent`,
 * recording the status it held in `archivedFromStatus`. A `removed` seat left
 * the chat before the archive and is not touched (parking it would clear its
 * `removedAt`).
 */
async function parkCharacterSeats(characterId: string): Promise<void> {
  const repos = getRepositories();
  await forEachCharacterSeat(characterId, 'parked', (chatId, participant) => {
    const status = participant.status ?? 'active';
    if (status === 'removed') return null;
    return repos.chats.setParticipantStatus(chatId, participant.id, 'absent', {
      archivedFromStatus: participant.archivedFromStatus ?? status,
    });
  });
}

/**
 * Rehydrate (§4.5): the park's inverse. A seat still parked at `absent` gets
 * back the status it recorded; one from an archive made before seats recorded
 * it comes back `active`, as it always did. A seat whose status was changed
 * while the character was archived keeps it. The record is cleared either way.
 */
async function restoreCharacterSeats(characterId: string): Promise<void> {
  const repos = getRepositories();
  await forEachCharacterSeat(characterId, 'restored', (chatId, participant) => {
    const recorded = participant.archivedFromStatus ?? null;
    const status = participant.status ?? 'active';
    if (status === 'absent') {
      return repos.chats.setParticipantStatus(chatId, participant.id, recorded ?? 'active', { archivedFromStatus: null });
    }
    if (recorded !== null) {
      return repos.chats.setParticipantStatus(chatId, participant.id, status, { archivedFromStatus: null });
    }
    return null;
  });
}

/**
 * Idempotent prune of everything the bundle now carries (§4.2a) — and only
 * that: `bundled` is the delete-set's outer bound (#675).
 *
 * Every step reports whether it succeeded and the result is their conjunction —
 * a caller must be able to tell "archived, prune incomplete" from "archived,
 * done", or the failure semantics are a fiction. Steps do not abort each other:
 * a vault link that refuses to delete should not also strand the memories.
 */
async function pruneArchivedCharacterState(characterId: string, bundled: BundledIds): Promise<boolean> {
  const steps = [
    await deleteOwnMemories(characterId, bundled),
    await pruneVault(characterId, bundled),
  ];
  const complete = steps.every(Boolean);
  if (!complete) {
    logger.warn('Archive prune incomplete; re-run archiveCharacter to finish', { characterId });
  }
  return complete;
}

async function deleteOwnMemories(characterId: string, bundled: BundledIds): Promise<boolean> {
  const repos = getRepositories();
  const globalRepos = getRepositories();
  try {
    const live = await repos.memories.findByCharacterId(characterId);
    // Only what the bundle carries: a memory written after the snapshot is in
    // no bundle, and deleting it would lose it for good.
    const memories = live.filter((memory) => bundled.memoryIds.has(memory.id));
    if (memories.length < live.length) {
      logger.info('Archive prune keeps memories written after the bundle was made', {
        characterId,
        kept: live.length - memories.length,
      });
    }
    if (memories.length > 0) {
      // Through the deletion chokepoint, never a bare row delete: it scrubs
      // the retired ids out of every surviving row's links and evicts their
      // vectors (bug 200), and deletes their embedding status rows (#702).
      await retireMemories(memories.map((memory) => memory.id), { reason: 'character-archive' });
    }
    // The vectors lived on those rows; drop whatever the cache still holds.
    memoryIndex.reload(characterId);
    return true;
  } catch (error) {
    logger.warn('Failed to delete memories for archived character', {
      characterId,
      error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * Prune the vault in place: delete every link outside the keep-set, then any
 * folder left with nothing kept beneath it.
 *
 * The keep-set (§4.2a): the ten managed-field documents, everything under
 * `Wardrobe/` and `Inventory/`, and the avatar links — `defaultImageId` plus every
 * `avatarOverrides[].imageId`. Those are ids old chat messages resolve through;
 * keeping the rows is what keeps their faces.
 *
 * Deletion goes through `deleteWithGC` — the document-store delete path — so
 * chunks cascade, the underlying file row is ref-counted before it is
 * collected, and link-group orphan GC runs. Never `deleteStoreCascade`: that
 * tears down the whole store, which is exactly what this revision stopped
 * doing. The mount point and `characterDocumentMountPointId` are never touched.
 *
 * Only links the bundle carries are candidates (#675): a link written into
 * the vault after the bundle's snapshot survives.
 *
 * A delete that fails throws, ends the loop and fails the step, so the caller
 * reports "prune incomplete". The surviving links are listed again after it all
 * the same: a doomed link that is still there, whatever the reason, fails it too.
 */
async function pruneVault(characterId: string, bundled: BundledIds): Promise<boolean> {
  const globalRepos = getRepositories();
  try {
    // Raw read: the
    // prune needs only pointer + avatar ids, and must work even if the overlay
    // is somehow broken mid-archive. Ownership was checked at entry.
    const character = await globalRepos.characters.findByIdRaw(characterId);
    const mountPointId = character?.characterDocumentMountPointId;
    if (!mountPointId) {
      // No vault: a pre-§4.2a tombstone whose vault was deleted outright, or a
      // character that never had one. Nothing to prune.
      return true;
    }

    // Switched off or being converted since the archive began: "prune incomplete", and it can be run again.
    if (!(await storeTakesWrites(mountPointId, 'archive.pruneVault', 'delete'))) return false;

    const isKeptLink = await linksKept(character, mountPointId);
    const isBundled = (link: { id: string; relativePath: string }): boolean =>
      bundled.linkIds.has(link.id) || bundled.pathsWithoutLinkId.has(link.relativePath.toLowerCase());
    const isDoomed = (link: { id: string; relativePath: string }): boolean => !isKeptLink(link) && isBundled(link);

    const links = await globalRepos.docMountFileLinks.findByMountPointId(mountPointId);
    const doomed = links.filter(isDoomed);
    const unbundled = links.filter((link) => !isKeptLink(link) && !isBundled(link));
    if (unbundled.length > 0) {
      logger.info('Archive prune keeps vault files the bundle does not carry', {
        characterId,
        mountPointId,
        kept: unbundled.length,
      });
    }

    for (const link of doomed) {
      // Chunk ids first: the delete cascades them away, and their
      // embedding_status rows would otherwise linger as permanent orphans.
      const chunks = await globalRepos.docMountChunks.findByLinkId(link.id);
      await globalRepos.docMountFileLinks.deleteWithGC(link.id);
      for (const chunk of chunks) {
        await globalRepos.embeddingStatus.deleteByEntity('MOUNT_CHUNK', chunk.id);
      }
    }

    const survivors = await globalRepos.docMountFileLinks.findByMountPointId(mountPointId);
    const undead = survivors.filter(isDoomed);
    if (undead.length > 0) {
      logger.warn('Vault prune left doomed links behind', {
        characterId,
        mountPointId,
        remaining: undead.length,
      });
      return false;
    }

    await pruneEmptyFolders(mountPointId, survivors);

    logger.debug('Pruned vault for archived character', {
      characterId,
      mountPointId,
      deleted: doomed.length,
      kept: survivors.length,
    });
    return true;
  } catch (error) {
    logger.warn('Failed to prune vault for archived character', {
      characterId,
      error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * Refuse to archive or to wake a character whose vault takes no write right now.
 * A character without a vault has none to ask, nor has one whose vault is gone.
 *
 * @throws StoreShutError
 */
async function guardVault(
  character: { characterDocumentMountPointId?: string | null },
  verb: StoreWriteVerb,
  door: string,
): Promise<void> {
  const mountPointId = character.characterDocumentMountPointId;
  if (!mountPointId) return;
  const vault = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (vault) await guardStoreWrite(vault, verb, { door });
}

/**
 * Delete folder rows with no kept content beneath them (`Mail/`,
 * `Conversation Summaries/`, photo folders, …). The `Wardrobe/` and
 * `Inventory/` folders are in the keep-set explicitly — they survive even when
 * empty — and so does any folder that still shelters a surviving link.
 */
async function pruneEmptyFolders(
  mountPointId: string,
  survivors: ReadonlyArray<{ relativePath: string }>,
): Promise<void> {
  const globalRepos = getRepositories();
  const keptPaths = survivors.map((link) => link.relativePath.toLowerCase());

  const folders = await globalRepos.docMountFolders.findByMountPointId(mountPointId);
  for (const folder of folders) {
    const folderPath = folder.path.toLowerCase();
    if (folderPath === '' || isInKeptFolder(`${folderPath}/`)) continue;
    const shelters = keptPaths.some((path) => path.startsWith(`${folderPath}/`));
    if (!shelters) {
      await globalRepos.docMountFolders.delete(folder.id);
    }
  }
}
