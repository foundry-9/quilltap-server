/**
 * The Almanack — Phase 4, "Touring the Scriptorium".
 *
 * The mount-index database — the half of the application the old capabilities
 * report never opened. Since the 4.4–4.9 cutovers this is where character
 * content, wardrobe, custom tools, photos, mail and scenarios actually live,
 * and where nearly all the bytes are.
 *
 * Everything reads through `mountRows` (the mount-index handle), never
 * `manager.rawQuery` — that addresses the main DB and would silently return
 * nothing for every `doc_mount_*` table.
 *
 * Tier classification (character vault / project store / group store / general)
 * is a cross-database question: the mount rows themselves don't know what they
 * belong to, so the owning ids are read from the main DB first and carried in.
 *
 * @module lib/tools/almanack/phase4-scriptorium
 */

import { getLastCharacterVaultBackfill } from '@/lib/startup/backfill-character-vaults';
import { CHARACTER_VAULT_ANCHOR_PATH, CHARACTER_METADATA_JSON_PATH } from '@/lib/characters/vault/layout';
import { logger } from '@/lib/logger';
import { readOr } from '@/lib/database/repositories/read-or';
import {
  getGeneralMountPointId,
  getLanternBackgroundsMountPointId,
  getUserUploadsMountPointId,
} from '@/lib/instance-settings';
import { listAllCustomTools } from '@/lib/pascal/custom-tools';
import { PHOTOS_FOLDER } from '@/lib/photos/photos-paths';
import { linkedAlbumFolder } from '@/lib/photos/album-places';
import { getRepositories } from '@/lib/repositories/factory';
import { escapeLikeLiteral } from '@/lib/database/repositories/like-escape';
import { MAIL_FOLDER } from '@/lib/post-office/mailbox';
import { WARDROBE_INSTRUCTIONS_PATH } from '@/lib/mount-index/character-vault';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { TOOLS_FOLDER } from '@/lib/pascal/custom-tool.types';
import { INVENTORY_FOLDER } from '@/lib/inventory/folders';
import { ATLAS_FOLDER } from '@/lib/atlas/folders';
import { DISGUISES_FOLDER } from '@/lib/disguises/folders';
import { CHARACTER_PROMPTS_FOLDER } from '@/lib/characters/vault/paths';
import { SUBPROMPTS_FOLDER } from '@/lib/subprompts/subprompts';
import { SUMMARIES_FOLDER } from '@/lib/file-storage/conversation-summary-vault-bridge';
import { COMMONPLACE_FOLDER } from '@/lib/memory/commonplace-file';
import { GROUP_KNOWLEDGE_FOLDER } from '@/lib/mount-index/group-knowledge';
import { THEME_DRAFTS_FOLDER } from '@/lib/themes/drafts/location';
import { getErrorMessage } from '@/lib/error-utils';
import { EMBEDDING_WIDTH_SQL, inClause, isMountIndexAvailable, mainRows, mountCount, mountRow, mountRows, num } from './db';
import { countStateFiles } from './state-files';
import type { MountPointSummaryRow, ScriptoriumInfo, SharedPathRow, WellKnownMountInfo } from './types';

const moduleLogger = logger.child({ module: 'almanack:scriptorium' });

/** Root-level folder each character vault keeps its wardrobe in. */
const WARDROBE_FOLDER = 'Wardrobe';
/** Root-level folder holding one markdown file per scenario. */
const SCENARIOS_FOLDER = 'Scenarios';
/** The keystone file: a vault without it reads as broken (a hard 503). */
const VAULT_KEYSTONE = CHARACTER_VAULT_ANCHOR_PATH;
/** Optional per-character free-form metadata document. */
const VAULT_METADATA = CHARACTER_METADATA_JSON_PATH;

/** Which mount ids belong to which tier, read from the main database. */
interface MountOwnership {
  characterVaults: Set<string>;
  projectStores: Set<string>;
  groupStores: Set<string>;
  generalMountId: string | null;
  uploadsMountId: string | null;
  lanternMountId: string | null;
}

async function collectMountOwnership(userId: string): Promise<MountOwnership> {
  const [characterRows, projectRows, groupRows, [generalId, uploadsId, lanternId]] =
    await Promise.all([
      mainRows<{ id: string }>(
        `SELECT "characterDocumentMountPointId" AS id FROM "characters"
         WHERE "userId" = ? AND "characterDocumentMountPointId" IS NOT NULL`,
        [userId],
        'scriptorium.characterVaultIds',
      ),
      mainRows<{ id: string }>(
        `SELECT "officialMountPointId" AS id FROM "projects" WHERE "officialMountPointId" IS NOT NULL`,
        [],
        'scriptorium.projectStoreIds',
      ),
      mainRows<{ id: string }>(
        `SELECT "officialMountPointId" AS id FROM "groups" WHERE "officialMountPointId" IS NOT NULL`,
        [],
        'scriptorium.groupStoreIds',
      ),
      readOr<[string | null, string | null, string | null]>(
        [null, null, null],
        () => Promise.all([getGeneralMountPointId(), getUserUploadsMountPointId(), getLanternBackgroundsMountPointId()]),
        'the report counts the built-in stores among the others',
      ),
    ]);

  return {
    characterVaults: new Set(characterRows.map(r => r.id)),
    projectStores: new Set(projectRows.map(r => r.id)),
    groupStores: new Set(groupRows.map(r => r.id)),
    generalMountId: generalId,
    uploadsMountId: uploadsId,
    lanternMountId: lanternId,
  };
}

/**
 * The LIKE pattern of the paths inside a folder, for a column under `lower()`: SQLite
 * folds ASCII letters only, so an accented capital stays as it is. A linked album can
 * have any name, a `_` or a `%` in it included.
 */
const underFolder = (folder: string): string => `${escapeLikeLiteral(foldStorePath(folder))}/%`;

/**
 * Count links whose path sits under `folder/` within the given mounts.
 * `excludeRelativePath` drops one exact (lowercased) path from the count —
 * used to keep `Wardrobe/instructions.md` out of the garment figures.
 */
function countLinksInFolder(
  mountIds: Iterable<string>,
  folder: string,
  excludeRelativePath?: string,
): number {
  const { sql, params } = inClause(mountIds);
  const exclusion = excludeRelativePath ? ' AND lower("relativePath") != ?' : '';
  return mountCount(
    `SELECT COUNT(*) AS n FROM "doc_mount_file_links"
     WHERE "mountPointId" IN ${sql} AND lower("relativePath") LIKE ? ESCAPE '\\'${exclusion}`,
    [
      ...params,
      underFolder(folder),
      ...(excludeRelativePath ? [excludeRelativePath.toLowerCase()] : []),
    ],
    `scriptorium.countLinksInFolder:${folder}`,
  );
}

/**
 * Count links under `folder/` in the given mounts whose document body matches
 * `pattern` — the cheap way to ask a frontmatter question in SQL.
 *
 * Approximate by construction: it is a substring match on the whole document,
 * not a YAML parse. Used only for coarse figures (archived wardrobe items,
 * unannounced letters) where an occasional false positive in a body is
 * immaterial and parsing every document would not be.
 */
function countLinksMatchingContent(
  mountIds: Iterable<string>,
  folder: string,
  pattern: string,
): number {
  const { sql, params } = inClause(mountIds);
  return mountCount(
    `SELECT COUNT(*) AS n
     FROM "doc_mount_file_links" l
     JOIN "doc_mount_documents" d ON d."fileId" = l."fileId"
     WHERE l."mountPointId" IN ${sql}
       AND lower(l."relativePath") LIKE ?
       AND d."content" LIKE ?`,
    [...params, `${folder.toLowerCase()}/%`, pattern],
    `scriptorium.countLinksMatchingContent:${folder}`,
  );
}

/**
 * Count the entries of an item family: files of one `extension` under `folder/` in the
 * given mounts, leaving out the reserved `images/` folders (an item's pictures
 * are filed beside it, at any depth) and, optionally, one exact path.
 *
 * Counting every link in the folder instead — as the wardrobe tally once did —
 * counts each item's pictures as items.
 */
function countItemsInFolder(
  mountIds: Iterable<string>,
  folder: string,
  excludeRelativePath?: string,
  extension = '.md',
): number {
  const { sql, params } = inClause(mountIds);
  const root = folder.toLowerCase();
  const exclusion = excludeRelativePath ? ' AND lower("relativePath") != ?' : '';
  return mountCount(
    `SELECT COUNT(*) AS n FROM "doc_mount_file_links"
     WHERE "mountPointId" IN ${sql}
       AND lower("relativePath") LIKE ?
       AND lower("relativePath") LIKE ?
       AND lower("relativePath") NOT LIKE ?
       AND lower("relativePath") NOT LIKE ?${exclusion}`,
    [
      ...params,
      `${root}/%`,
      `%${extension}`,
      `${root}/images/%`,
      `${root}/%/images/%`,
      ...(excludeRelativePath ? [excludeRelativePath.toLowerCase()] : []),
    ],
    `scriptorium.countItemsInFolder:${folder}`,
  );
}

/**
 * Theme drafts in Quilltap General. A draft is a folder (`Themes/<id>/…`), not
 * a file, so this counts distinct first segments under `Themes/`.
 */
function countThemeDrafts(generalMountId: string | null): number {
  if (!generalMountId) return 0;
  const prefixLength = THEME_DRAFTS_FOLDER.length + 2; // 1-based index just past `Themes/`
  return mountCount(
    `SELECT COUNT(DISTINCT substr(rest, 1, instr(rest, '/') - 1)) AS n
     FROM (
       SELECT substr(lower("relativePath"), ?) AS rest
       FROM "doc_mount_file_links"
       WHERE "mountPointId" = ? AND lower("relativePath") LIKE ?
     )
     WHERE instr(rest, '/') > 1`,
    [prefixLength, generalMountId, `${THEME_DRAFTS_FOLDER.toLowerCase()}/%`],
    'scriptorium.themeDrafts',
  );
}

/** Total bytes of links under `folder/` in the given mounts (blobs + text). */
function bytesInFolder(mountIds: Iterable<string>, folder: string): number {
  const { sql, params } = inClause(mountIds);
  const row = mountRow<{ bytes: number }>(
    `SELECT COALESCE(SUM(f."fileSizeBytes"), 0) AS bytes
     FROM "doc_mount_file_links" l
     JOIN "doc_mount_files" f ON f."id" = l."fileId"
     WHERE l."mountPointId" IN ${sql} AND lower(l."relativePath") LIKE ? ESCAPE '\\'`,
    [...params, underFolder(folder)],
    `scriptorium.bytesInFolder:${folder}`,
  );
  return num(row?.bytes);
}

/**
 * The files of the database-backed stores that have the path of a folder, or
 * files below them. An earlier version could leave them so. Now such a path is
 * refused (`assertRoomInStore`), and the ones there are stay as they are until
 * somebody renames the file: the store cannot be written out to a folder before.
 * Null when a query failed, which is not "none".
 */
function collectSharedPaths(): SharedPathRow[] | null {
  interface PathRow { mountPointId: string; store: string; path: string }
  const failed: PathRow[] = [];
  const files = mountRows<PathRow>(
    `SELECT l."mountPointId" AS mountPointId, p."name" AS store, l."relativePath" AS path
     FROM "doc_mount_file_links" l JOIN "doc_mount_points" p ON p."id" = l."mountPointId"
     WHERE p."mountType" = 'database' ORDER BY p."name", l."relativePath"`,
    [], 'scriptorium.sharedPaths.files', failed,
  );
  const folders = mountRows<PathRow>(
    `SELECT f."mountPointId" AS mountPointId, p."name" AS store, f."path" AS path
     FROM "doc_mount_folders" f JOIN "doc_mount_points" p ON p."id" = f."mountPointId"
     WHERE p."mountType" = 'database'`,
    [], 'scriptorium.sharedPaths.folders', failed,
  );
  if (files === failed || folders === failed) return null;

  const key = (mountPointId: string, path: string) => `${mountPointId}/${foldStorePath(path)}`;
  const folderKeys = new Set(folders.map((folder) => key(folder.mountPointId, folder.path)));
  const below = new Map(files.map((file) => [key(file.mountPointId, file.path), 0]));
  for (const file of files) {
    for (let cut = file.path.lastIndexOf('/'); cut > 0; cut = file.path.lastIndexOf('/', cut - 1)) {
      const above = key(file.mountPointId, file.path.slice(0, cut));
      const count = below.get(above);
      if (count !== undefined) below.set(above, count + 1);
    }
  }
  return files
    .map((file) => ({ store: file.store, path: file.path, filesBelow: below.get(key(file.mountPointId, file.path)) ?? 0, at: key(file.mountPointId, file.path) }))
    .filter((file) => file.filesBelow > 0 || folderKeys.has(file.at))
    .map(({ store, path, filesBelow }) => ({ store, path, filesBelow }));
}

/** An empty tour, for when the mount index is unreachable or a collector fails. */
export function emptyScriptorium(): ScriptoriumInfo {
  return {
    available: false,
    mountPoints: {
      total: 0,
      enabled: 0,
      byKind: [],
      scanErrors: 0,
      conversionErrors: 0,
      scanStatuses: [],
      conversionStatuses: [],
      wellKnown: [],
      sharedPaths: null,
    },
    content: {
      fileRows: 0,
      linkRows: 0,
      documentRows: 0,
      documentTextBytes: 0,
      blobRows: 0,
      blobBytes: 0,
      blobsByMimeType: [],
      chunkRows: 0,
      unembeddedChunks: 0,
      chunkTokens: 0,
      chunkDimensions: [],
    },
    links: {
      dedupRatio: 0,
      hardLinkGroups: 0,
      hardLinkedLinks: 0,
      extractionErrors: 0,
      conversionErrors: 0,
      policyEmbedDenied: 0,
      policyCharacterReadDenied: 0,
      policyCharacterWriteDenied: 0,
    },
    characterVaults: { total: 0, withKeystone: 0, missingKeystone: 0, invalidKeystone: [], withMetadata: 0 },
    wardrobe: [],
    itemFamilies: [],
    vaultContents: {
      systemPrompts: 0,
      subprompts: 0,
      conversationSummaries: 0,
      commonplaceDigests: 0,
      groupKnowledge: 0,
      themeDrafts: 0,
    },
    customTools: {
      total: 0,
      byStore: [],
      withPresets: 0,
      presetFiles: 0,
      withLlmConsult: 0,
      withEffects: 0,
      metadataGated: 0,
      parseFailures: 0,
      parseFailureDetail: [],
    },
    postOffice: { letters: 0, unannounced: 0, mailboxes: 0 },
    photos: {
      characterVaultPhotos: 0,
      characterVaultBytes: 0,
      userGalleryPhotos: 0,
      userGalleryBytes: 0,
    },
    scenarios: [],
    stateCascade: {
      chatsWithState: 0,
      projectsWithState: 0,
      groupsWithState: 0,
      generalStatePresent: false,
    },
  };
}

/** The whole tour. */
export async function collectScriptorium(
  userId: string,
  chatsWithState: number,
): Promise<ScriptoriumInfo> {
  if (!isMountIndexAvailable()) {
    moduleLogger.warn('Mount index unavailable; Scriptorium section will report as unreachable');
    return emptyScriptorium();
  }

  const ownership = await collectMountOwnership(userId);

  // --- Mount points -------------------------------------------------------

  const byKindRows = mountRows<{
    mountType: string;
    storeType: string;
    count: number;
    enabled: number;
    fileCount: number;
    chunkCount: number;
    totalSizeBytes: number;
  }>(
    `SELECT "mountType"                                          AS mountType,
            "storeType"                                          AS storeType,
            COUNT(*)                                             AS count,
            SUM(CASE WHEN "enabled" = 1 THEN 1 ELSE 0 END)       AS enabled,
            COALESCE(SUM("fileCount"), 0)                        AS fileCount,
            COALESCE(SUM("chunkCount"), 0)                       AS chunkCount,
            COALESCE(SUM("totalSizeBytes"), 0)                   AS totalSizeBytes
     FROM "doc_mount_points"
     GROUP BY mountType, storeType
     ORDER BY count DESC`,
    [],
    'scriptorium.mountsByKind',
  );

  const byKind: MountPointSummaryRow[] = byKindRows.map(r => ({
    mountType: r.mountType,
    storeType: r.storeType,
    count: num(r.count),
    enabled: num(r.enabled),
    fileCount: num(r.fileCount),
    chunkCount: num(r.chunkCount),
    totalSizeBytes: num(r.totalSizeBytes),
  }));

  const scanStatuses = mountRows<{ status: string; count: number }>(
    `SELECT COALESCE("scanStatus", 'idle') AS status, COUNT(*) AS count
     FROM "doc_mount_points" GROUP BY status ORDER BY count DESC`,
    [],
    'scriptorium.scanStatuses',
  ).map(r => ({ status: r.status, count: num(r.count) }));

  const conversionStatuses = mountRows<{ status: string; count: number }>(
    `SELECT COALESCE("conversionStatus", 'idle') AS status, COUNT(*) AS count
     FROM "doc_mount_points" GROUP BY status ORDER BY count DESC`,
    [],
    'scriptorium.conversionStatuses',
  ).map(r => ({ status: r.status, count: num(r.count) }));

  const mountTotals = mountRow<{ total: number; enabled: number; scanErr: number; convErr: number }>(
    `SELECT COUNT(*)                                                        AS total,
            SUM(CASE WHEN "enabled" = 1 THEN 1 ELSE 0 END)                  AS enabled,
            SUM(CASE WHEN "lastScanError" IS NOT NULL
                      AND "lastScanError" != '' THEN 1 ELSE 0 END)          AS scanErr,
            SUM(CASE WHEN "conversionStatus" = 'error' THEN 1 ELSE 0 END)   AS convErr
     FROM "doc_mount_points"`,
    [],
    'scriptorium.mountTotals',
  );

  const wellKnownSpecs: Array<{ label: string; settingKey: string; id: string | null }> = [
    { label: 'Quilltap Uploads', settingKey: 'userUploadsMountPointId', id: ownership.uploadsMountId },
    { label: 'Quilltap General', settingKey: 'generalMountPointId', id: ownership.generalMountId },
    {
      label: 'Lantern Backgrounds',
      settingKey: 'lanternBackgroundsMountPointId',
      id: ownership.lanternMountId,
    },
  ];

  const wellKnown: WellKnownMountInfo[] = wellKnownSpecs.map(spec => {
    if (!spec.id) {
      return {
        label: spec.label,
        settingKey: spec.settingKey,
        mountPointId: null,
        name: null,
        resolved: false,
      };
    }
    const row = mountRow<{ name: string }>(
      `SELECT "name" FROM "doc_mount_points" WHERE "id" = ?`,
      [spec.id],
      'scriptorium.wellKnownMount',
    );
    return {
      label: spec.label,
      settingKey: spec.settingKey,
      mountPointId: spec.id,
      name: row?.name ?? null,
      // A pointer that resolves to nothing means the provisioning migration
      // ran against a database that has since lost the row — worth surfacing.
      resolved: !!row,
    };
  });

  const sharedPaths = collectSharedPaths();
  moduleLogger.debug('Looked for paths that are a file and a folder at once', { found: sharedPaths?.length ?? null });

  // --- Content totals -----------------------------------------------------

  const fileRows = mountCount(`SELECT COUNT(*) AS n FROM "doc_mount_files"`, [], 'scriptorium.files');
  const linkRows = mountCount(
    `SELECT COUNT(*) AS n FROM "doc_mount_file_links"`,
    [],
    'scriptorium.links',
  );

  const documentTotals = mountRow<{ rows: number; bytes: number }>(
    `SELECT COUNT(*) AS rows, COALESCE(SUM(length("content")), 0) AS bytes
     FROM "doc_mount_documents"`,
    [],
    'scriptorium.documents',
  );

  const blobTotals = mountRow<{ rows: number; bytes: number }>(
    `SELECT COUNT(*) AS rows, COALESCE(SUM("sizeBytes"), 0) AS bytes FROM "doc_mount_blobs"`,
    [],
    'scriptorium.blobs',
  );

  const blobsByMimeType = mountRows<{ storedMimeType: string; count: number; bytes: number }>(
    `SELECT "storedMimeType" AS storedMimeType, COUNT(*) AS count, COALESCE(SUM("sizeBytes"), 0) AS bytes
     FROM "doc_mount_blobs"
     GROUP BY storedMimeType ORDER BY bytes DESC`,
    [],
    'scriptorium.blobsByMimeType',
  ).map(r => ({
    storedMimeType: r.storedMimeType,
    count: num(r.count),
    bytes: num(r.bytes),
  }));

  const chunkTotals = mountRow<{ rows: number; unembedded: number; tokens: number }>(
    `SELECT COUNT(*)                                                    AS rows,
            SUM(CASE WHEN "embedding" IS NULL THEN 1 ELSE 0 END)        AS unembedded,
            COALESCE(SUM("tokenCount"), 0)                              AS tokens
     FROM "doc_mount_chunks"`,
    [],
    'scriptorium.chunks',
  );

  const chunkDimensions = mountRows<{ dimensions: number; vectors: number }>(
    `SELECT ${EMBEDDING_WIDTH_SQL} AS dimensions,
            COUNT(*) AS vectors
     FROM "doc_mount_chunks"
     WHERE "embedding" IS NOT NULL
     GROUP BY dimensions
     ORDER BY vectors DESC`,
    [],
    'scriptorium.chunkDimensions',
  ).map(r => ({ dimensions: num(r.dimensions), vectors: num(r.vectors) }));

  // --- Links, hard links and per-document policy --------------------------

  const linkTotals = mountRow<{
    groups: number;
    grouped: number;
    extractionErrors: number;
    conversionErrors: number;
    noEmbed: number;
    noRead: number;
    noWrite: number;
  }>(
    `SELECT COUNT(DISTINCT "linkGroupId")                                   AS groups,
            SUM(CASE WHEN "linkGroupId" IS NOT NULL THEN 1 ELSE 0 END)      AS grouped,
            SUM(CASE WHEN "extractionStatus" = 'error' THEN 1 ELSE 0 END)   AS extractionErrors,
            SUM(CASE WHEN "conversionStatus" = 'error' THEN 1 ELSE 0 END)   AS conversionErrors,
            SUM(CASE WHEN "allowEmbed" = 0 THEN 1 ELSE 0 END)               AS noEmbed,
            SUM(CASE WHEN "allowCharacterRead" = 0 THEN 1 ELSE 0 END)       AS noRead,
            SUM(CASE WHEN "allowCharacterWrite" = 0 THEN 1 ELSE 0 END)      AS noWrite
     FROM "doc_mount_file_links"`,
    [],
    'scriptorium.linkTotals',
  );

  // --- Character-vault health --------------------------------------------

  const vaultIds = ownership.characterVaults;
  const { sql: vaultSql, params: vaultParams } = inClause(vaultIds);

  const withKeystone = mountCount(
    `SELECT COUNT(DISTINCT "mountPointId") AS n FROM "doc_mount_file_links"
     WHERE "mountPointId" IN ${vaultSql} AND lower("relativePath") = ?`,
    [...vaultParams, VAULT_KEYSTONE.toLowerCase()],
    'scriptorium.vaultKeystones',
  );
  const withMetadata = mountCount(
    `SELECT COUNT(DISTINCT "mountPointId") AS n FROM "doc_mount_file_links"
     WHERE "mountPointId" IN ${vaultSql} AND lower("relativePath") = ?`,
    [...vaultParams, VAULT_METADATA.toLowerCase()],
    'scriptorium.vaultMetadata',
  );

  // --- Wardrobe by tier ---------------------------------------------------

  const wardrobeTiers: Array<{ tier: string; ids: Iterable<string> }> = [
    { tier: 'character', ids: vaultIds },
    { tier: 'project', ids: ownership.projectStores },
    { tier: 'group', ids: ownership.groupStores },
    { tier: 'general', ids: ownership.generalMountId ? [ownership.generalMountId] : [] },
  ];

  const wardrobe = wardrobeTiers.map(({ tier, ids }) => ({
    tier,
    // The dressing-instructions file lives in the folder but is not a garment.
    items: countItemsInFolder(ids, WARDROBE_FOLDER, WARDROBE_INSTRUCTIONS_PATH),
    archived: countLinksMatchingContent(ids, WARDROBE_FOLDER, '%archived: true%'),
  }));

  // --- The other item families, and what else the stores hold -------------

  const itemFamilies = wardrobeTiers.map(({ tier, ids }) => ({
    tier,
    // Inventory objects are JSON documents; the other families are markdown.
    inventory: countItemsInFolder(ids, INVENTORY_FOLDER, undefined, '.json'),
    atlas: countItemsInFolder(ids, ATLAS_FOLDER),
    disguises: countItemsInFolder(ids, DISGUISES_FOLDER),
  }));

  const vaultContents = {
    systemPrompts: countItemsInFolder(vaultIds, CHARACTER_PROMPTS_FOLDER),
    subprompts: countItemsInFolder(vaultIds, SUBPROMPTS_FOLDER),
    conversationSummaries: countItemsInFolder(vaultIds, SUMMARIES_FOLDER),
    commonplaceDigests: countItemsInFolder(vaultIds, COMMONPLACE_FOLDER),
    groupKnowledge: countLinksInFolder(ownership.groupStores, GROUP_KNOWLEDGE_FOLDER),
    themeDrafts: countThemeDrafts(ownership.generalMountId),
  };

  // --- Custom tools (Pascal's Workbench) ----------------------------------

  let customTools = emptyScriptorium().customTools;
  try {
    const library = await listAllCustomTools();
    const byStoreCounts = new Map<string, number>();
    let withLlmConsult = 0;
    let withEffects = 0;
    let metadataGated = 0;

    for (const entry of library.entries) {
      byStoreCounts.set(entry.mountName, (byStoreCounts.get(entry.mountName) ?? 0) + 1);
      if (entry.definition.llm) withLlmConsult++;
      if (entry.definition.effects && entry.definition.effects.length > 0) withEffects++;
      if (entry.definition.availableWhen || entry.definition.withheldWhen) metadataGated++;
    }

    // Presets are sibling `Tools/{tool}.{preset}.settings.json` documents, so
    // they are counted from the file links rather than the definitions.
    const presetRows = mountRows<{ relativePath: string }>(
      `SELECT "relativePath" AS relativePath FROM "doc_mount_file_links"
       WHERE lower("relativePath") LIKE ? AND lower("relativePath") LIKE '%.settings.json'`,
      [`${TOOLS_FOLDER.toLowerCase()}/%`],
      'scriptorium.toolPresets',
    );
    const toolsWithPresets = new Set(
      presetRows
        .map(r => {
          const filename = r.relativePath.slice(`${TOOLS_FOLDER}/`.length);
          const dot = filename.indexOf('.');
          return dot > 0 ? filename.slice(0, dot) : null;
        })
        .filter((name): name is string => !!name),
    );

    customTools = {
      total: library.entries.length,
      byStore: [...byStoreCounts.entries()]
        .map(([store, count]) => ({ store, count }))
        .sort((a, b) => b.count - a.count || a.store.localeCompare(b.store)),
      withPresets: toolsWithPresets.size,
      presetFiles: presetRows.length,
      withLlmConsult,
      withEffects,
      metadataGated,
      parseFailures: library.errors.length,
      parseFailureDetail: library.errors.slice(0, 20).map(e => ({
        store: e.mountName,
        path: e.definitionPath,
        reason: e.reason,
      })),
    };
  } catch (error) {
    moduleLogger.warn('Failed to inventory custom tools', { error: getErrorMessage(error) });
  }

  // --- The Post Office ----------------------------------------------------

  const letters = countLinksInFolder(vaultIds, MAIL_FOLDER);
  const unannounced = countLinksMatchingContent(vaultIds, MAIL_FOLDER, '%alerted: false%');
  const mailboxes = mountCount(
    `SELECT COUNT(DISTINCT "mountPointId") AS n FROM "doc_mount_file_links"
     WHERE "mountPointId" IN ${vaultSql} AND lower("relativePath") LIKE ?`,
    [...vaultParams, `${MAIL_FOLDER.toLowerCase()}/%`],
    'scriptorium.mailboxes',
  );

  // --- Photos -------------------------------------------------------------

  const galleryIds = ownership.uploadsMountId ? [ownership.uploadsMountId] : [];
  // In a store on disk `photos` can be a link, and the album is then filed where it leads (#1150).
  const linkedGallery = ownership.uploadsMountId
    ? await linkedAlbumFolder(await getRepositories().docMountPoints.findById(ownership.uploadsMountId)) : null;
  const galleryFolders = [PHOTOS_FOLDER, ...(linkedGallery === null ? [] : [linkedGallery])];
  const overGallery = (count: (mountIds: string[], folder: string) => number): number =>
    galleryFolders.reduce((sum, folder) => sum + count(galleryIds, folder), 0);

  // --- Scenarios by tier --------------------------------------------------

  const scenarios = wardrobeTiers.map(({ tier, ids }) => ({
    tier,
    count: countLinksInFolder(ids, SCENARIOS_FOLDER),
    // Same LIKE match the wardrobe tally uses — the flag is frontmatter, so
    // an archived scenario is one whose file body contains `archived: true`.
    archived: countLinksMatchingContent(ids, SCENARIOS_FOLDER, '%archived: true%'),
  }));

  // --- State cascade ------------------------------------------------------

  const projectsWithState = countStateFiles(ownership.projectStores, 'scriptorium.stateFiles');
  const groupsWithState = countStateFiles(ownership.groupStores, 'scriptorium.stateFiles');
  const generalStatePresent =
    ownership.generalMountId !== null &&
    countStateFiles([ownership.generalMountId], 'scriptorium.stateFiles') > 0;

  return {
    available: true,
    mountPoints: {
      total: num(mountTotals?.total),
      enabled: num(mountTotals?.enabled),
      byKind,
      scanErrors: num(mountTotals?.scanErr),
      conversionErrors: num(mountTotals?.convErr),
      scanStatuses,
      conversionStatuses,
      wellKnown,
      sharedPaths,
    },
    content: {
      fileRows,
      linkRows,
      documentRows: num(documentTotals?.rows),
      documentTextBytes: num(documentTotals?.bytes),
      blobRows: num(blobTotals?.rows),
      blobBytes: num(blobTotals?.bytes),
      blobsByMimeType,
      chunkRows: num(chunkTotals?.rows),
      unembeddedChunks: num(chunkTotals?.unembedded),
      chunkTokens: num(chunkTotals?.tokens),
      chunkDimensions,
    },
    links: {
      dedupRatio: fileRows > 0 ? linkRows / fileRows : 0,
      hardLinkGroups: num(linkTotals?.groups),
      hardLinkedLinks: num(linkTotals?.grouped),
      extractionErrors: num(linkTotals?.extractionErrors),
      conversionErrors: num(linkTotals?.conversionErrors),
      policyEmbedDenied: num(linkTotals?.noEmbed),
      policyCharacterReadDenied: num(linkTotals?.noRead),
      policyCharacterWriteDenied: num(linkTotals?.noWrite),
    },
    characterVaults: {
      total: vaultIds.size,
      withKeystone,
      // A linked vault with no `properties.json` is precisely the state that
      // makes `findById` throw CharacterVaultUnavailableError — a 503 for that
      // character. Worth a line of its own.
      missingKeystone: Math.max(0, vaultIds.size - withKeystone),
      // The boot heal reports a present-but-invalid keystone and leaves it
      // alone (#148); this is where the operator hears of it.
      invalidKeystone: (getLastCharacterVaultBackfill()?.invalidKeystones ?? []).map(
        ({ characterId, name, detail }) => ({ characterId, name, detail }),
      ),
      withMetadata,
    },
    wardrobe,
    itemFamilies,
    vaultContents,
    customTools,
    postOffice: { letters, unannounced, mailboxes },
    photos: {
      characterVaultPhotos: countLinksInFolder(vaultIds, PHOTOS_FOLDER),
      characterVaultBytes: bytesInFolder(vaultIds, PHOTOS_FOLDER),
      userGalleryPhotos: overGallery(countLinksInFolder),
      userGalleryBytes: overGallery(bytesInFolder),
    },
    scenarios,
    stateCascade: {
      chatsWithState,
      projectsWithState,
      groupsWithState,
      generalStatePresent,
    },
  };
}
