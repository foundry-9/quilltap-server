/**
 * Back-compat folding for pre-rework backup shapes. Pure data transforms with
 * no DB or filesystem access: legacy outfit presets become composite wardrobe
 * items, legacy per-character equipped-slot maps (single UUID-or-null) are
 * upgraded to the array shape the current restore path consumes, and an
 * archived `files.json` is folded into the link identity a stored file has
 * since refactor 4.17 ({@link foldLegacyFileRows}).
 *
 * @module backup/restore/legacy-migrations
 */

import { WARDROBE_SLOT_TYPES } from '@/lib/schemas/wardrobe.types';
import type { WardrobeItemType, EquippedSlots } from '@/lib/schemas/wardrobe.types';
import type { LegacyFileRow } from '@/lib/files/legacy-file-row';
import type { FileRowFactsSource } from '@/lib/files/file-row-facts';
import type {
  DocMountLinkAlias,
  DocMountLinkMeta,
  DocMountLinkSubject,
} from '@/lib/schemas/mount-index.types';
import {
  buildLinkIndex,
  planLegacyRowAliases,
  type AliasPlanResult,
  type LegacyAliasLinkRow,
  type LinkIndex,
  type MountBlobFileRow,
} from '@/lib/files/legacy-row-aliases';
import { planLinkMetaForFileRows, type FileRowForLinkMeta, type LinkMetaPlanResult } from '@/lib/files/link-meta-backfill';
import type { NewDocMountLinkAlias } from '@/lib/database/repositories/doc-mount-link-aliases.repository';

/**
 * Legacy outfit preset shape — only used to fold old backups into composites.
 * Kept local since the type is otherwise gone from the data model.
 */
export interface LegacyOutfitPreset {
  id: string;
  characterId: string | null;
  name: string;
  description: string | null;
  slots: {
    top: string | null;
    bottom: string | null;
    footwear: string | null;
    accessories: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

/**
 * Legacy per-character equipped slot shape from pre-rework backups: each slot
 * holds a single UUID or null instead of an array of UUIDs.
 */
export interface LegacyEquippedSlots {
  top: string | null;
  bottom: string | null;
  footwear: string | null;
  accessories: string | null;
}

/**
 * Slot-order for stable componentItemIds derivation when folding legacy presets.
 */
const LEGACY_SLOT_ORDER: ReadonlyArray<keyof LegacyOutfitPreset['slots']> = [
  'top',
  'bottom',
  'footwear',
  'accessories',
];

/**
 * Compute the deduped, ordered list of slot types covered by the non-null
 * components of a legacy preset. Order follows LEGACY_SLOT_ORDER.
 */
export function dedupeAndOrderSlotTypes(
  slots: LegacyOutfitPreset['slots']
): WardrobeItemType[] {
  const seen = new Set<WardrobeItemType>();
  const out: WardrobeItemType[] = [];
  for (const slot of LEGACY_SLOT_ORDER) {
    if (slots[slot] && !seen.has(slot)) {
      seen.add(slot);
      out.push(slot);
    }
  }
  // A composite must always declare at least one type. If every slot is null
  // (a malformed legacy preset), fall back to "accessories" so the schema
  // validation still passes.
  if (out.length === 0) out.push('accessories');
  return out;
}

/**
 * Collect non-null component IDs from the legacy slot map in slot order.
 */
export function orderedComponentIds(slots: LegacyOutfitPreset['slots']): string[] {
  const ids: string[] = [];
  for (const slot of LEGACY_SLOT_ORDER) {
    const id = slots[slot];
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * Detect the per-character equipped-slot shape and upgrade legacy `id|null`
 * shapes to `id ? [id] : []`. Idempotent: already-array shapes pass through.
 */
export function upgradeLegacyEquippedSlots(
  raw: LegacyEquippedSlots | EquippedSlots | null | undefined
): EquippedSlots | null {
  if (!raw) return null;
  const upgrade = (val: unknown): string[] => {
    if (Array.isArray(val)) return val.filter((v): v is string => typeof v === 'string');
    if (typeof val === 'string') return [val];
    return [];
  };
  // Built over the live slot list rather than the four legacy names: slots the
  // legacy shape never had (hair) simply upgrade to `[]`, which is the correct
  // reading of a backup written before they existed.
  return Object.fromEntries(
    WARDROBE_SLOT_TYPES.map((slot) => [slot, upgrade((raw as Record<string, unknown>)[slot])]),
  ) as unknown as EquippedSlots;
}

// ============================================================================
// files.json → link identity (refactor 4.17 file identity §5.9, Phase 10)
// ============================================================================

/** One archived `files` row, as the restore is about to write it. */
export interface LegacyFileRowInput {
  /** The row (remapped in a new-account restore). */
  row: Pick<
    LegacyFileRow,
    | 'id'
    | 'originalFilename'
    | 'category'
    | 'source'
    | 'width'
    | 'height'
    | 'generationPrompt'
    | 'generationModel'
    | 'generationRevisedPrompt'
    | 'generationKey'
    | 'generationModeration'
    | 'tags'
    | 'linkedTo'
    | 'mountLinkId'
    | 'createdAt'
    | 'updatedAt'
  > & Partial<Pick<LegacyFileRow, 'description' | 'projectId' | 'folderPath'>>;
  /** The row's id in the backup: what the backup's text quotes. */
  archivedId: string;
  /**
   * The `mount-blob:` key of the blob the backup carries for the row's bytes
   * (remapped as the restore writes it), or null when the backup carries its
   * bytes in no store (a disk-keyed row, an archive bundle, a blob gone before
   * the backup): today's replay re-ingests those.
   */
  carriedStorageKey: string | null;
}

/** What the backup carries beside `files.json`, as the restore will write it. */
export interface FoldLegacyFileRowsInput {
  rows: readonly LegacyFileRowInput[];
  /** The archived links (`doc-mount-file-links.json`). */
  links: readonly LegacyAliasLinkRow[];
  /** The archived blobs: each blob's content (`doc-mount-blobs.json`). */
  blobs: ReadonlyArray<{ id: string; fileId: string }>;
  /** The archived aliases (`doc-mount-link-aliases.json`), each keyed by a retired `files.id` as the text quotes it. */
  aliases: ReadonlyArray<Pick<DocMountLinkAlias, 'legacyFileId' | 'linkId' | 'matchedBy'>>;
  /** The links the backup carries meta for (`doc-mount-link-meta.json`): their meta and subjects stand. */
  linkIdsWithMeta: Iterable<string>;
}

/** What {@link foldLegacyFileRows} counted. */
export interface LegacyFileFoldResult {
  rows: number;
  /** Rows whose bytes the backup carries in no store: left to the replay. */
  replay: number;
  /** Carried rows matched to an archived link. */
  mapped: number;
  /** Of those, through an alias the backup carries. */
  viaCarriedAlias: number;
  /**
   * Carried rows no archived link in their store holds. Not restored: such a
   * row's upload was deleted from its store while the row stayed, so it names
   * nothing the source instance showed (refactor 4.17 Phase 11).
   */
  unmatched: number;
  /** Mapped rows whose link the backup carries meta for (that meta stands). */
  metaCarried: number;
  /** How the rule matched the rest (`planLegacyRowAliases`). */
  aliasPlan: AliasPlanResult;
  /** How their meta was planned (`planLinkMetaForFileRows`). */
  metaPlan: LinkMetaPlanResult;
}

/**
 * An archived `files.json` folded into link identity: the restore's
 * `files.id → link id` map, the aliases and link meta it writes, and the rows
 * it leaves to the replay.
 */
export interface LegacyFileFold {
  /** Row id (as restored) → its link id, for every carried row the fold matched. */
  storedFiles: Map<string, string>;
  /** Ids (as restored) of the rows whose bytes the backup carries in no store. */
  replay: Set<string>;
  /** Ids (as restored) of carried rows no archived link holds. */
  unmatched: string[];
  /**
   * Aliases to write once the links have landed: under each matched row's
   * archived id (what the backup's text quotes) unless the backup carries
   * that alias already, and under its id here when that differs.
   */
  aliases: NewDocMountLinkAlias[];
  /** Meta and subjects for the matched links the backup carries none for. */
  meta: DocMountLinkMeta[];
  subjects: DocMountLinkSubject[];
  result: LegacyFileFoldResult;
  /**
   * What {@link refoldOntoLandedLinks} needs to match a carried row again once
   * the links are in: each carried row as the rule reads it, the links the
   * backup's aliases claim, and the links whose meta the backup carries.
   */
  carried: CarriedFileRow[];
  claimed: string[];
  linkIdsWithMeta: Set<string>;
}

/** One carried row as the matching rule and the meta planner read it. */
export interface CarriedFileRow {
  plan: MountBlobFileRow;
  metaRow: FileRowForLinkMeta;
  /** What only the row knew (caption, project, recorded folder): `planFileRowFacts`' input. */
  facts: FileRowFactsSource;
  archivedId: string;
}

/** The part of a row the facts planner reads (`planFileRowFacts`). */
export function factsSourceOf(row: LegacyFileRowInput['row']): FileRowFactsSource {
  return {
    id: row.id,
    category: row.category,
    description: row.description ?? null,
    projectId: row.projectId ?? null,
    folderPath: row.folderPath ?? null,
    createdAt: row.createdAt,
  };
}

function emptyAliasPlanResult(): AliasPlanResult {
  return { rowsConsidered: 0, alreadyAliased: 0, recorded: 0, inferred: 0, shared: 0, noBytes: 0, noLink: 0 };
}

function emptyLinkMetaPlanResult(): LinkMetaPlanResult {
  return { rowsConsidered: 0, planned: 0, viaRecorded: 0, viaAlias: 0, skippedCategory: 0, noLink: 0, malformed: 0, valuesDropped: 0, valuesCoerced: 0 };
}

function rowForLinkMeta(row: LegacyFileRowInput['row']): FileRowForLinkMeta {
  return {
    id: row.id,
    category: row.category,
    source: row.source,
    width: row.width ?? null,
    height: row.height ?? null,
    generationPrompt: row.generationPrompt ?? null,
    generationModel: row.generationModel ?? null,
    generationRevisedPrompt: row.generationRevisedPrompt ?? null,
    generationKey: row.generationKey ?? null,
    generationModeration: row.generationModeration ?? null,
    tags: [...(row.tags ?? [])],
    linkedTo: [...(row.linkedTo ?? [])],
    mountLinkId: row.mountLinkId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
  };
}

/**
 * Fold an archived `files.json` into the identity a stored file has since
 * refactor 4.17 (file identity spec §5.9): its link. Pure: it reads only the
 * backup's own rows, links, blobs, aliases and meta, as the restore is about
 * to write them (so, in a new-account restore, remapped), and never the
 * instance's tables.
 *
 * - A row whose bytes the backup carries in no store (`carriedStorageKey`
 *   null) is left to today's replay through `writeLibraryFileBytes`, whose
 *   bridge writes its meta beside the new link; the restore maps it to that
 *   link afterwards.
 * - Every other row is matched to an archived link by one rule: the backup's
 *   own alias for its archived id while the backup carries that link, else
 *   the 4.17 migration's (`planLegacyRowAliases`: its recorded `mountLinkId`
 *   while that link holds the key's content, else the key's store's links to
 *   that content, one to one by name and creation time), with every link a
 *   carried alias names out of the inferred pool. That gives the map the
 *   reference remap uses, an alias under the archived id (and under the row's
 *   id here when a new-account restore gave it another), and the link's meta
 *   and subjects from the row (`planLinkMetaForFileRows`) when the backup
 *   carries none for that link.
 * - A carried row no archived link holds (its store's copy was deleted while
 *   the row stayed) is counted (`unmatched`) and not restored: it is not
 *   replayed, which would bring a deleted file back, and since refactor 4.17
 *   Phase 11 there is no `files` row to restore it as.
 *
 * What only a row knew (its caption, its project, the folder a re-filed file
 * was filed under) is not planned here: the links' captions and meta are the
 * instance's once they land, so restore plans those facts
 * (`planFileRowFacts`) against the landed links at the end
 * (`applyRestoredFileFold`), from each carried row's `facts`.
 *
 * `ARCHIVE` and `BACKUP` rows are never a file in a store: they get no meta
 * (and an archive bundle's disk key sends it to the replay, as before).
 */
export function foldLegacyFileRows(input: FoldLegacyFileRowsInput): LegacyFileFold {
  const index = buildLinkIndex(input.links);
  const contentOfBlob = new Map(input.blobs.map((blob) => [blob.id, blob.fileId] as const));
  const carried = new Map(input.aliases.map((alias) => [alias.legacyFileId, alias] as const));
  const archivedIdOf = new Map(input.rows.map((entry) => [entry.row.id, entry.archivedId] as const));

  const storedFiles = new Map<string, string>();
  const replay = new Set<string>();
  const aliases: NewDocMountLinkAlias[] = [];
  const toPlan: MountBlobFileRow[] = [];
  const carriedRows: CarriedFileRow[] = [];
  let viaCarriedAlias = 0;

  for (const { row, archivedId, carriedStorageKey } of input.rows) {
    if (!carriedStorageKey) {
      replay.add(row.id);
      continue;
    }
    const planRow: MountBlobFileRow = {
      id: row.id,
      storageKey: carriedStorageKey,
      mountLinkId: row.mountLinkId ?? null,
      originalFilename: row.originalFilename,
      createdAt: row.createdAt,
    };
    carriedRows.push({ plan: planRow, metaRow: rowForLinkMeta(row), facts: factsSourceOf(row), archivedId });
    const alias = carried.get(archivedId);
    if (alias && index.linkIds.has(alias.linkId)) {
      storedFiles.set(row.id, alias.linkId);
      viaCarriedAlias++;
      // The archived id's alias comes back with the backup's table; the row's
      // id here needs its own for the row-in-hand reads.
      if (row.id !== archivedId) {
        aliases.push({ legacyFileId: row.id, linkId: alias.linkId, matchedBy: alias.matchedBy });
      }
      continue;
    }
    toPlan.push(planRow);
  }

  // Links any alias the backup carries already names are out of the inferred pool.
  const claimed = Array.from(carried.values(), (alias) => alias.linkId);
  const plan = toPlan.length > 0
    ? planLegacyRowAliases(toPlan, storedFiles, index, (blobId) => contentOfBlob.get(blobId) ?? null, { claimed })
    : { aliases: [], result: emptyAliasPlanResult() };
  for (const alias of plan.aliases) {
    storedFiles.set(alias.legacyFileId, alias.linkId);
    const archivedId = archivedIdOf.get(alias.legacyFileId) ?? alias.legacyFileId;
    aliases.push({ legacyFileId: archivedId, linkId: alias.linkId, matchedBy: alias.matchedBy });
    if (archivedId !== alias.legacyFileId) {
      aliases.push({ legacyFileId: alias.legacyFileId, linkId: alias.linkId, matchedBy: alias.matchedBy });
    }
  }
  const unmatched = toPlan.filter((row) => !storedFiles.has(row.id)).map((row) => row.id);

  // Meta and subjects from the rows, for the matched links the backup carries
  // none for: a backup made before 4.18 carries none at all.
  const withMeta = new Set(input.linkIdsWithMeta);
  const { metaPlan, metaCarried } = planMetaForMappedRows(carriedRows, storedFiles, withMeta);

  return {
    storedFiles,
    replay,
    unmatched,
    aliases,
    meta: metaPlan.meta,
    subjects: metaPlan.subjects,
    result: {
      rows: input.rows.length,
      replay: replay.size,
      mapped: storedFiles.size,
      viaCarriedAlias,
      unmatched: unmatched.length,
      metaCarried,
      aliasPlan: plan.result,
      metaPlan: metaPlan.result,
    },
    carried: carriedRows,
    claimed,
    linkIdsWithMeta: withMeta,
  };
}

/**
 * Meta and subjects from the rows the map gives a link, for the links whose
 * meta the backup does not carry (a backup made before 4.18 carries none).
 */
function planMetaForMappedRows(
  rows: readonly CarriedFileRow[],
  storedFiles: ReadonlyMap<string, string>,
  withMeta: ReadonlySet<string>,
): { metaPlan: { meta: DocMountLinkMeta[]; subjects: DocMountLinkSubject[]; result: LinkMetaPlanResult }; metaCarried: number } {
  let metaCarried = 0;
  const metaRows: FileRowForLinkMeta[] = [];
  for (const { metaRow } of rows) {
    const linkId = storedFiles.get(metaRow.id);
    if (!linkId) continue;
    if (withMeta.has(linkId)) {
      metaCarried++;
      continue;
    }
    metaRows.push(metaRow);
  }
  metaRows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id));
  const metaPlan = metaRows.length > 0
    ? planLinkMetaForFileRows(metaRows, (row) => {
      const linkId = storedFiles.get(row.id);
      return linkId ? { linkId, recorded: row.mountLinkId === linkId } : null;
    })
    : { meta: [], subjects: [], result: emptyLinkMetaPlanResult() };
  return { metaPlan, metaCarried };
}

/** What {@link refoldOntoLandedLinks} did. */
export interface LandedRefoldResult {
  /** Rows the fold mapped to a link that did not land. */
  notLanded: number;
  /** Of those, rows the rule matched again to a link that is here. */
  rematched: number;
}

/**
 * The fold, held against the links that are here once the restore's links
 * and blobs are in. A carried link may not land (its path is taken, its store
 * was not restored), and a reference re-addressed to it would name nothing.
 * So the map keeps only rows whose link is here; the rest are matched again by
 * the same rule (`planLegacyRowAliases`) against the links that are (so one
 * holding the same content in the same store still takes them); aliases to a
 * link that is not here are dropped; and meta is planned for the rows matched
 * again (written `INSERT OR IGNORE`, so meta a link has stands). Pure: the
 * caller reads `landed` and `contentOf` from the instance.
 */
export function refoldOntoLandedLinks(
  fold: LegacyFileFold,
  landed: LinkIndex,
  contentOf: (blobId: string) => string | null,
): { fold: LegacyFileFold; meta: DocMountLinkMeta[]; subjects: DocMountLinkSubject[]; result: LandedRefoldResult } {
  const storedFiles = new Map<string, string>();
  const dropped = new Set<string>();
  for (const [rowId, linkId] of fold.storedFiles) {
    if (landed.linkIds.has(linkId)) storedFiles.set(rowId, linkId);
    else dropped.add(rowId);
  }
  if (dropped.size === 0) {
    return { fold, meta: [], subjects: [], result: { notLanded: 0, rematched: 0 } };
  }

  const again = fold.carried.filter((row) => dropped.has(row.plan.id));
  const plan = planLegacyRowAliases(again.map((row) => row.plan), storedFiles, landed, contentOf, {
    claimed: fold.claimed.filter((linkId) => landed.linkIds.has(linkId)),
  });
  const archivedIdOf = new Map(again.map((row) => [row.plan.id, row.archivedId] as const));
  const aliases = fold.aliases.filter((alias) => landed.linkIds.has(alias.linkId));
  const rematched = new Map<string, string>();
  for (const alias of plan.aliases) {
    storedFiles.set(alias.legacyFileId, alias.linkId);
    rematched.set(alias.legacyFileId, alias.linkId);
    const archivedId = archivedIdOf.get(alias.legacyFileId) ?? alias.legacyFileId;
    aliases.push({ legacyFileId: archivedId, linkId: alias.linkId, matchedBy: alias.matchedBy });
    if (archivedId !== alias.legacyFileId) {
      aliases.push({ legacyFileId: alias.legacyFileId, linkId: alias.linkId, matchedBy: alias.matchedBy });
    }
  }
  const { metaPlan } = planMetaForMappedRows(again, rematched, fold.linkIdsWithMeta);
  const stillUnmatched = again.filter((row) => !rematched.has(row.plan.id)).map((row) => row.plan.id);

  return {
    fold: {
      ...fold,
      storedFiles,
      aliases,
      unmatched: [...fold.unmatched, ...stillUnmatched],
      result: { ...fold.result, mapped: storedFiles.size, unmatched: fold.result.unmatched + stillUnmatched.length },
    },
    meta: metaPlan.meta,
    subjects: metaPlan.subjects,
    result: { notLanded: dropped.size, rematched: rematched.size },
  };
}
