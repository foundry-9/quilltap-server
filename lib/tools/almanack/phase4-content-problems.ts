/**
 * The Almanack — Phase 4, the content-problems check.
 *
 * Several kinds of hand-editable content are read past with a warning in the
 * log rather than an error: a `state.json` that will not parse, two wardrobe
 * items sharing a slug, a note kept in `Wardrobe/` that is not a garment, a
 * Core packet over its soft budget. The warning repeats on every read and
 * appears nowhere in the UI, so the user never learns the file needs fixing.
 * This check lists each one with the store and the file or item it is about.
 *
 * Read-only: it never fixes, rewrites or re-projects anything.
 *
 * One door per decision. No rule is restated here; each finding comes from the
 * detector the acting code itself uses:
 *   - `readStateJsonBody` (`lib/utils/state-json.ts`) — the store overlay and
 *     the General state reader classify `state.json` through it;
 *   - `readCharacterVaultWardrobe` + `indexWardrobeItemsBySlug`
 *     (`lib/wardrobe/vault-readers.ts`) — duplicate ids and slug clashes;
 *   - `isWardrobeItemDocumentPath` / `isWardrobeItemDocument`
 *     (`lib/wardrobe/vault-parsers.ts`) — which `Wardrobe/*.md` files are items;
 *   - `assembleCorePacket` + `isCorePacketOverBudget`, with the budget from
 *     `resolveCoreWhisperConfig` — the Core whisper's own estimate and budget.
 *
 * Every check, and every store within a check, is independently caught: one
 * broken store costs its own findings (named in `failedChecks`), never the
 * section.
 *
 * @module lib/tools/almanack/phase4-content-problems
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId, getInstanceSettings } from '@/lib/instance-settings';
import { readStateJsonBody } from '@/lib/utils/state-json';
import { PROJECT_STATE_JSON_PATH } from '@/lib/projects/project-store/schema';
import { GROUP_STATE_JSON_PATH } from '@/lib/groups/group-store/schema';
import { GENERAL_STATE_JSON_PATH } from '@/lib/mount-index/general-state';
import { CHARACTER_WARDROBE_FOLDER } from '@/lib/mount-index/character-vault';
import {
  indexWardrobeItemsBySlug,
  readCharacterVaultWardrobe,
} from '@/lib/wardrobe/vault-readers';
import { isWardrobeItemDocument, isWardrobeItemDocumentPath } from '@/lib/wardrobe/vault-parsers';
import {
  assembleCorePacket,
  isCorePacketOverBudget,
  resolveCoreWhisperConfig,
} from '@/lib/services/aurora-notifications/core-whisper';
import { inClause, isMountIndexAvailable, mainRows, mountRows } from './db';
import type { ContentProblemRow, ContentProblemsInfo } from './types';

const moduleLogger = logger.child({ module: 'almanack:content-problems' });

/** What a store is called in the report when its row has no name. */
const UNNAMED_STORE = '(unnamed store)';

interface CheckResult {
  problems: ContentProblemRow[];
  failed: string[];
}

/** An empty result, for when the collector fails or the mount index is down. */
export function emptyContentProblems(): ContentProblemsInfo {
  return { checked: false, problems: [], failedChecks: [] };
}

/** Run one check, turning a throw into a named failure rather than an aborted section. */
async function runCheck(name: string, fn: () => Promise<CheckResult>): Promise<CheckResult> {
  try {
    const result = await fn();
    moduleLogger.debug('Content-problems check finished', {
      check: name,
      problems: result.problems.length,
      failedStores: result.failed.length,
    });
    return result;
  } catch (error) {
    moduleLogger.warn('Content-problems check failed; its findings are missing', {
      check: name,
      error: getErrorMessage(error),
    });
    return { problems: [], failed: [name] };
  }
}

/** Store names by mount id, read from the mount index in one query. */
function storeNames(mountIds: Iterable<string>): Map<string, string> {
  const ids = [...new Set(mountIds)];
  if (ids.length === 0) return new Map();
  const { sql, params } = inClause(ids);
  const rows = mountRows<{ id: string; name: string | null }>(
    `SELECT "id", "name" FROM "doc_mount_points" WHERE "id" IN ${sql}`,
    params,
    'contentProblems.storeNames',
  );
  return new Map(rows.map(r => [r.id, r.name || UNNAMED_STORE]));
}

// ----------------------------------------------------------------------------
// state.json in project, group and General stores
// ----------------------------------------------------------------------------

/** Check every project, group and General `state.json` body. */
export async function checkStateFiles(): Promise<CheckResult> {
  const [projectRows, groupRows, generalId] = await Promise.all([
    mainRows<{ id: string }>(
      `SELECT "officialMountPointId" AS id FROM "projects" WHERE "officialMountPointId" IS NOT NULL`,
      [],
      'contentProblems.projectStoreIds',
    ),
    mainRows<{ id: string }>(
      `SELECT "officialMountPointId" AS id FROM "groups" WHERE "officialMountPointId" IS NOT NULL`,
      [],
      'contentProblems.groupStoreIds',
    ),
    getGeneralMountPointId(),
  ]);

  // Each tier is read at its own path constant, through the same repository
  // call the overlays use, so "the file" means the file they read.
  const tiers: Array<{ label: string; mountIds: string[]; path: string }> = [
    { label: 'project', mountIds: projectRows.map(r => r.id), path: PROJECT_STATE_JSON_PATH },
    { label: 'group', mountIds: groupRows.map(r => r.id), path: GROUP_STATE_JSON_PATH },
    { label: 'general', mountIds: generalId ? [generalId] : [], path: GENERAL_STATE_JSON_PATH },
  ];

  const repos = getRepositories();
  const problems: ContentProblemRow[] = [];
  const failed: string[] = [];
  const found: Array<{ mountPointId: string; path: string; kind: ContentProblemRow['kind']; detail: string }> = [];

  for (const tier of tiers) {
    if (tier.mountIds.length === 0) continue;
    let docs: Array<{ mountPointId: string; relativePath: string; content: string | null }>;
    try {
      docs = await repos.docMountDocuments.findManyByMountPointsAndPath(tier.mountIds, tier.path);
    } catch (error) {
      moduleLogger.warn('Could not read state.json files for a tier', {
        tier: tier.label,
        error: getErrorMessage(error),
      });
      failed.push(`${tier.label} state.json files`);
      continue;
    }
    for (const doc of docs) {
      try {
        const reading = readStateJsonBody(doc.content ?? '');
        if (reading.kind === 'unparseable') {
          found.push({ mountPointId: doc.mountPointId, path: doc.relativePath, kind: 'state-json-unparseable', detail: reading.error });
        } else if (reading.kind === 'not-object') {
          const shape = Array.isArray(reading.value) ? 'an array' : `a ${typeof reading.value}`;
          found.push({ mountPointId: doc.mountPointId, path: doc.relativePath, kind: 'state-json-not-object', detail: `holds ${shape}` });
        }
      } catch (error) {
        moduleLogger.warn('Could not check a state.json file', {
          mountPointId: doc.mountPointId,
          error: getErrorMessage(error),
        });
        failed.push(`state.json in store ${doc.mountPointId}`);
      }
    }
    moduleLogger.debug('Checked state.json files', { tier: tier.label, stores: tier.mountIds.length, files: docs.length });
  }

  const names = storeNames(found.map(f => f.mountPointId));
  for (const f of found) {
    problems.push({
      kind: f.kind,
      store: names.get(f.mountPointId) ?? UNNAMED_STORE,
      subject: f.path,
      detail: f.detail,
    });
  }
  return { problems, failed };
}

// ----------------------------------------------------------------------------
// Wardrobe folders
// ----------------------------------------------------------------------------

/** Every store that can hold a `Wardrobe/` folder: character vaults and the shared tiers. */
async function wardrobeStoreIds(userId: string): Promise<string[]> {
  const [characterRows, projectRows, groupRows, generalId] = await Promise.all([
    mainRows<{ id: string }>(
      `SELECT "characterDocumentMountPointId" AS id FROM "characters"
       WHERE "userId" = ? AND "characterDocumentMountPointId" IS NOT NULL`,
      [userId],
      'contentProblems.characterVaultIds',
    ),
    mainRows<{ id: string }>(
      `SELECT "officialMountPointId" AS id FROM "projects" WHERE "officialMountPointId" IS NOT NULL`,
      [],
      'contentProblems.projectStoreIds',
    ),
    mainRows<{ id: string }>(
      `SELECT "officialMountPointId" AS id FROM "groups" WHERE "officialMountPointId" IS NOT NULL`,
      [],
      'contentProblems.groupStoreIds',
    ),
    getGeneralMountPointId(),
  ]);
  return [
    ...new Set([
      ...characterRows.map(r => r.id),
      ...projectRows.map(r => r.id),
      ...groupRows.map(r => r.id),
      ...(generalId ? [generalId] : []),
    ]),
  ];
}

/** Check one store's `Wardrobe/` folder. Throws on a read failure; the caller catches. */
async function checkOneWardrobe(mountPointId: string): Promise<Omit<ContentProblemRow, 'store'>[]> {
  const repos = getRepositories();
  const docs = await repos.docMountDocuments.findManyByMountPointsInFolder(
    [mountPointId],
    CHARACTER_WARDROBE_FOLDER,
    '.md',
    { recursive: true },
  );
  if (docs.length === 0) return [];

  const out: Omit<ContentProblemRow, 'store'>[] = [];

  // An item path whose frontmatter has no valid `types` list is not a garment:
  // the reader skips it with a warning on every read.
  for (const doc of docs) {
    if (isWardrobeItemDocumentPath(doc.relativePath) && !isWardrobeItemDocument(doc)) {
      out.push({ kind: 'wardrobe-file-without-types', subject: doc.relativePath, detail: '' });
    }
  }

  const vault = await readCharacterVaultWardrobe(mountPointId);
  if (vault) {
    for (const dup of vault.duplicates ?? []) {
      out.push({
        kind: 'wardrobe-duplicate-id',
        subject: dup.path,
        detail: `item ${dup.itemId}; kept: ${dup.keptPath}`,
      });
    }
    for (const clash of indexWardrobeItemsBySlug(vault.items).clashes) {
      const path = vault.pathById?.get(clash.item.id);
      const heldPath = vault.pathById?.get(clash.heldBy.id);
      out.push({
        kind: 'wardrobe-slug-clash',
        subject: path ? `${clash.item.title} (${path})` : `${clash.item.title} (${clash.item.id})`,
        detail: `slug "${clash.slug}" is held by ${heldPath ?? clash.heldBy.id}; this item is ${clash.item.id}`,
      });
    }
  }
  return out;
}

/** Check every wardrobe-bearing store. */
export async function checkWardrobes(userId: string): Promise<CheckResult> {
  const mountIds = await wardrobeStoreIds(userId);
  const found: Array<{ mountPointId: string; row: Omit<ContentProblemRow, 'store'> }> = [];
  const failed: string[] = [];

  for (const mountPointId of mountIds) {
    try {
      for (const row of await checkOneWardrobe(mountPointId)) found.push({ mountPointId, row });
    } catch (error) {
      moduleLogger.warn('Could not check a store\'s Wardrobe folder', {
        mountPointId,
        error: getErrorMessage(error),
      });
      failed.push(`Wardrobe in store ${mountPointId}`);
    }
  }
  moduleLogger.debug('Checked Wardrobe folders', { stores: mountIds.length, findings: found.length });

  const names = storeNames(found.map(f => f.mountPointId));
  return {
    problems: found.map(f => ({ ...f.row, store: names.get(f.mountPointId) ?? UNNAMED_STORE })),
    failed,
  };
}

// ----------------------------------------------------------------------------
// Core packets
// ----------------------------------------------------------------------------

/** Check every character's Core packet against the Core whisper's soft budget. */
export async function checkCorePackets(userId: string): Promise<CheckResult> {
  // The budget the turn path uses: `resolveCoreWhisperConfig` over the
  // instance's Core whisper settings. The budget is not a chat or character
  // rung, so no chat and no character are needed to resolve it.
  const settings = await getInstanceSettings();
  const budget = resolveCoreWhisperConfig(null, null, settings?.coreWhisper ?? null).packetTokenBudget;

  const characters = await mainRows<{ id: string; name: string; vaultId: string | null }>(
    `SELECT "id", "name", "characterDocumentMountPointId" AS vaultId
     FROM "characters" WHERE "userId" = ? ORDER BY "name"`,
    [userId],
    'contentProblems.characters',
  );

  const found: Array<{ vaultId: string | null; row: Omit<ContentProblemRow, 'store'> }> = [];
  const failed: string[] = [];
  for (const character of characters) {
    try {
      const packet = await assembleCorePacket(character.id, budget);
      if (packet && isCorePacketOverBudget(packet.approxTokens, budget)) {
        found.push({
          vaultId: character.vaultId,
          row: {
            kind: 'core-packet-over-budget',
            subject: character.name,
            detail:
              `about ${packet.approxTokens.toLocaleString()} tokens against a budget of ` +
              `${budget.toLocaleString()}, from ${packet.files.length} Core file${packet.files.length === 1 ? '' : 's'}`,
          },
        });
      }
    } catch (error) {
      moduleLogger.warn('Could not check a character\'s Core packet', {
        characterId: character.id,
        error: getErrorMessage(error),
      });
      failed.push(`Core packet for ${character.name}`);
    }
  }
  moduleLogger.debug('Checked Core packets', { characters: characters.length, overBudget: found.length, budget });

  const names = storeNames(found.map(f => f.vaultId).filter((id): id is string => !!id));
  return {
    problems: found.map(f => ({
      ...f.row,
      store: f.vaultId ? (names.get(f.vaultId) ?? UNNAMED_STORE) : '(no vault)',
    })),
    failed,
  };
}

// ----------------------------------------------------------------------------
// The section
// ----------------------------------------------------------------------------

/** Every content problem the application currently reads past. */
export async function collectContentProblems(userId: string): Promise<ContentProblemsInfo> {
  if (!isMountIndexAvailable()) {
    moduleLogger.debug('Mount index unavailable; content problems not checked');
    return emptyContentProblems();
  }

  const results = await Promise.all([
    runCheck('state.json files', () => checkStateFiles()),
    runCheck('Wardrobe folders', () => checkWardrobes(userId)),
    runCheck('Core packets', () => checkCorePackets(userId)),
  ]);

  const problems = results.flatMap(r => r.problems);
  problems.sort(
    (a, b) =>
      a.store.localeCompare(b.store) || a.kind.localeCompare(b.kind) || a.subject.localeCompare(b.subject),
  );
  const failedChecks = results.flatMap(r => r.failed);

  moduleLogger.debug('Content problems collected', {
    problems: problems.length,
    failedChecks: failedChecks.length,
  });
  return { checked: true, problems, failedChecks };
}
