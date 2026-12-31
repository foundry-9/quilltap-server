/**
 * The pictures a page's collage may draw from (spec §3.1).
 *
 *   - home      — every story background on the instance;
 *   - project   — story backgrounds painted for the project's chats: filed
 *                 under the project (in its own store), or filed for a chat
 *                 now in it (a chat can be moved into a project after its
 *                 backdrops were painted);
 *   - character — that character's avatar rolls.
 *
 * Read from the links and their meta (refactor 4.17 file identity spec,
 * Phase 8): a picture is a live link, its provenance is its meta, and the
 * chats it is for are its subjects. Every pool keeps image types only, one
 * picture per sha256, then passes through `filterForCollage`; the result is
 * sorted by link id, so a seeded shuffle over it is deterministic.
 *
 * @module dynamic-backgrounds/pools
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getLanternBackgroundsStore } from '@/lib/file-storage/lantern-store-bridge';
import { getProjectDocumentStoreToRead } from '@/lib/file-storage/project-store-bridge';
import { isStoryBackgroundFile } from '@/lib/photos/generated-image-kind';
import { filedFolderPaths, folderPathOfLink } from '@/lib/files/refiled-folder';
import { findRollsForCharacter } from '@/lib/photos/avatar-rolls-service';
import {
  findStoredFilesByLinkIds,
  findStoredFilesBySubjectsAny,
  storedMimeTypeOf,
  type StoredFileRecord,
} from '@/lib/files/stored-file-records';
import type { DynamicBackgroundsSettings } from '@/lib/schemas/settings.types';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { filterForCollage } from './eligibility';

const log = logger.child({ module: 'dynamic-backgrounds.pools' });

export type CollageScope = 'home' | 'project' | 'character';

export const COLLAGE_SCOPES: readonly CollageScope[] = ['home', 'project', 'character'];

/** One picture a collage may use. */
export interface CollageSource {
  /** The picture's link id: its identity, and the key the plan names it by. */
  linkId: string;
  sha256: string;
  /** Pixel size; assumed 16:9 (backdrops) or 2:3 (avatars) when not recorded. */
  width: number;
  height: number;
  /** The link, for `readStoredFileBytes`. */
  link: DocMountFileLinkWithContent;
}

/** The project named does not exist. */
export class CollageScopeNotFoundError extends Error {
  constructor(scope: CollageScope, id: string) {
    super(`No ${scope} ${id}`);
    this.name = 'CollageScopeNotFoundError';
  }
}

type Repos = ReturnType<typeof getRepositories>;

/** Assumed sizes when a picture has no recorded dimensions; tiles are cover-cropped, so a wrong guess only crops. */
const ASSUMED_BACKDROP = { width: 1600, height: 900 };
const ASSUMED_AVATAR = { width: 800, height: 1200 };

function isImageMime(mimeType: string | null | undefined): boolean {
  return !!mimeType && mimeType.toLowerCase().startsWith('image/');
}

/**
 * Keep the generated, non-roll images that are story backgrounds, judged by
 * the shared rule (`isStoryBackgroundFile`) over the link itself: in the
 * `story-backgrounds/` folder the job files a project's backdrops under, or
 * under `generated/` in the Lantern Backgrounds store (image-tool pictures
 * share that store under `tool/`, so the store alone does not tell them apart).
 */
async function keepStoryBackgrounds(candidates: readonly StoredFileRecord[], repos: Repos): Promise<StoredFileRecord[]> {
  const generated = candidates.filter(
    ({ meta }) => !!meta && meta.source === 'GENERATED' && meta.category === 'IMAGE' && !meta.generationKey,
  );
  // The folder each was filed under: its link's, or the one its row recorded
  // when it was re-filed into Uploads (a pre-4.17 project-less backdrop's
  // `/story-backgrounds/`, filed under `recovered/` at start-up).
  const folders = generated.length > 0 ? await filedFolderPaths(generated.map(({ link }) => link), repos) : new Map<string, string>();
  const folderOf = (link: StoredFileRecord['link']) => folders.get(link.id) ?? folderPathOfLink(link.relativePath);
  const needsLantern = generated.some(({ link }) => folderOf(link) !== '/story-backgrounds/');
  const lanternMountPointId = needsLantern ? (await getLanternBackgroundsStore())?.mountPointId ?? null : null;
  const kept = generated.filter(({ link }) =>
    isStoryBackgroundFile(
      { folderPath: folderOf(link) },
      !!lanternMountPointId && link.mountPointId === lanternMountPointId ? [link.relativePath] : [],
    ),
  );
  log.debug('Story backgrounds kept', {
    candidates: candidates.length,
    generated: generated.length,
    kept: kept.length,
    lanternRead: needsLantern,
  });
  return kept;
}

async function loadHomeCandidates(repos: Repos): Promise<StoredFileRecord[]> {
  const generated = (await repos.docMountLinkMeta.findGeneratedImages()).filter((meta) => !meta.generationKey);
  const records = await findStoredFilesByLinkIds(generated.map((meta) => meta.linkId), repos);
  log.debug('Home collage candidates', { generated: generated.length, links: records.length });
  return keepStoryBackgrounds(records, repos);
}

async function loadProjectCandidates(projectId: string, repos: Repos): Promise<StoredFileRecord[]> {
  const project = await repos.projects.findById(projectId);
  if (!project) throw new CollageScopeNotFoundError('project', projectId);
  const chatIds = (await repos.chats.findByProjectId(projectId)).map((c) => c.id);
  // Filed under the project: the pictures in its own store, the store a
  // project's upload (and its story backgrounds) is written into.
  const store = await getProjectDocumentStoreToRead(projectId);
  const [linked, filedMeta] = await Promise.all([
    findStoredFilesBySubjectsAny(chatIds, repos),
    store ? repos.docMountLinkMeta.findInMountPoints([store.mountPointId]) : Promise.resolve([]),
  ]);
  const filed = await findStoredFilesByLinkIds(filedMeta.map(({ meta }) => meta.linkId), repos);
  const byId = new Map<string, StoredFileRecord>();
  for (const record of [...filed, ...linked]) byId.set(record.linkId, record);
  log.debug('Project collage candidates', {
    projectId,
    chats: chatIds.length,
    storeMountPointId: store?.mountPointId ?? null,
    filed: filed.length,
    linked: linked.length,
    files: byId.size,
  });
  return keepStoryBackgrounds(Array.from(byId.values()), repos);
}

async function loadCharacterCandidates(characterId: string, repos: Repos): Promise<StoredFileRecord[]> {
  const character = await repos.characters.findByIdRaw(characterId);
  if (!character || character.archivedAt) {
    log.debug('No character pool (missing or archived)', { characterId, archived: !!character?.archivedAt });
    return [];
  }
  return findRollsForCharacter(characterId, repos);
}

/**
 * The fit, deduplicated pool for a scope, sorted by link id. Throws
 * `CollageScopeNotFoundError` for an unknown project.
 */
export async function loadCollagePool(
  target: { scope: CollageScope; id: string | null; userId: string },
  settings: Pick<DynamicBackgroundsSettings, 'allowUncensored'>,
  repos: Repos = getRepositories(),
): Promise<CollageSource[]> {
  const { scope, id } = target;
  let candidates: StoredFileRecord[];
  switch (scope) {
    case 'home':
      candidates = await loadHomeCandidates(repos);
      break;
    case 'project':
      candidates = await loadProjectCandidates(id as string, repos);
      break;
    case 'character':
      candidates = await loadCharacterCandidates(id as string, repos);
      break;
  }

  const seen = new Set<string>();
  const deduped = candidates
    .filter(({ link }) => isImageMime(storedMimeTypeOf(link)) && !!link.sha256)
    .sort((a, b) => a.linkId.localeCompare(b.linkId))
    .filter(({ link }) => {
      if (seen.has(link.sha256)) return false;
      seen.add(link.sha256);
      return true;
    })
    .map((record) => ({ ...record, sha256: record.link.sha256 }));

  const fit = await filterForCollage(deduped, settings, repos);
  const assumed = scope === 'character' ? ASSUMED_AVATAR : ASSUMED_BACKDROP;
  const pool = fit
    .map<CollageSource>(({ linkId, link, meta, sha256 }) => {
      const width = meta?.width;
      const height = meta?.height;
      const known = !!width && !!height && width > 0 && height > 0;
      return {
        linkId,
        sha256,
        width: known ? (width as number) : assumed.width,
        height: known ? (height as number) : assumed.height,
        link,
      };
    })
    .sort((a, b) => a.linkId.localeCompare(b.linkId));

  log.debug('Collage pool resolved', {
    scope,
    id,
    candidates: candidates.length,
    deduped: deduped.length,
    fit: pool.length,
  });
  return pool;
}

/**
 * A short fingerprint of a pool, so a cached collage is never served after
 * the pool it was drawn from has changed.
 */
export function poolFingerprint(pool: readonly CollageSource[]): string {
  let h = 2166136261;
  for (const s of pool) {
    for (let i = 0; i < s.linkId.length; i++) {
      h ^= s.linkId.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  }
  return `${pool.length}:${(h >>> 0).toString(16)}`;
}
