/**
 * Side-effect applier — where a custom tool's resolved effects actually land.
 *
 * The execution core (`executeCustomTool`) resolves a run's effects pure —
 * which effect fires, what value it writes — and both entrances hand the
 * result here. This module decides WHERE each write goes and issues the
 * writes, batched one per touched store.
 *
 * ## Progress writes ride inside the metadata replace
 *
 * A `progress.<id>.<field>` effect is a metadata write wearing a hat: the
 * `progressions` key lives inside `metadata.json`, so these fold into the very
 * same `metadataNext` copy and land in the ONE character write below. The
 * job-child contract is untouched — still one whole-object replace, still no
 * read-your-writes.
 *
 * Writing a field of an id nobody authored CREATES the progression with
 * defaults, and effects apply in file order against the local copy, so
 * `endTime` first and `startTime` second is fine: the second sees the first.
 * After every effect is folded, each touched entry is re-validated; one that
 * comes out invalid (an `endTime` no longer after its `startTime`, say) has
 * its writes DROPPED and its pre-run entry restored, with a warning — and the
 * roll still stands. Pascal announces either way; a broken countdown never
 * sinks a hand that has already been dealt.
 *
 * ## "Write where it lives"
 *
 * A `state.<path>` effect lands at the tier whose top-level first path segment
 * already exists, searched in cascade-precedence order chat → project → group
 * → general (the project tier only when the cascade carries a `projectId`, the
 * group tier only under the exactly-one rule, `groupTier.status === 'single'`).
 * A key found nowhere defaults to the CHAT tier — the most local store, the
 * least blast radius. The search runs against the local working copies, so an
 * earlier effect that minted a fresh key at the chat tier pins later writes of
 * that key there too.
 *
 * A tier the cascade could not read (`cascade.unreadableTiers`) ends the
 * search: the key may live there, so an effect whose key was not found in a
 * tier above it is skipped with a warning rather than written lower down or
 * minted at the chat tier, where it would hide the real value (#1046). The
 * unreadable tier itself is never written.
 *
 * Known consequence, documented rather than fixed: with two or more applicable
 * groups the cascade's group tier contributes nothing (the exactly-one rule),
 * so a key living only in group state is invisible to this search and the
 * effect shadows it at the chat tier — consistent with what a read of the
 * merged cascade would have shown.
 *
 * ## A fact sheet that cannot be read is left alone
 *
 * A `metadata.json` with a typing error in it hydrates as `{}`, and the whole
 * sheet is written, so setting one key on that snapshot would erase what the
 * person typed. Before any metadata or progress effect is folded the file is
 * read strictly (`factSheetBase`). When it is not a JSON object, or the read
 * fails, those effects are dropped with a warning and the others go on.
 *
 * ## Job-child safety
 *
 * Every write goes through the buffered `getRepositories()` proxy, and apart
 * from that check nothing here re-reads a store: the cascade and the metadata
 * snapshot are the bases the caller hands over. State tiers and character
 * metadata are whole-object replaces, so a stale base puts old values back. The
 * run service therefore reads the bases again just before calling here in the
 * parent (`freshEffectBases`, #929). In the job child it does not: there every
 * run reads its own bases through the child proxy, whose whole-object overlay
 * answers with the state (#967) and the fact sheet (#1045) an earlier run in
 * the job buffered. The triggered tools of one reply share one reading of the
 * character, so there `onMetadataWritten` carries the sheet forward.
 *
 * ## Wardrobe gestures go after the writes, inventory gestures after those
 *
 * A `wardrobe` effect is not a write into any of these stores; it is a
 * sequence of outfit changes through the wardrobe chokepoint, applied by
 * `applyWardrobeEffects` (`wardrobe-effects.ts`) AFTER every write here has
 * committed, and an `inventory` effect is a sequence of equip gestures
 * through the Inventory's chokepoints, applied by `applyInventoryEffects`
 * (`inventory-effects.ts`) after the wardrobe's. The order exists so the
 * three appliers' store reads never interleave; it is NOT visibility — every
 * effect's `when` was decided by the pure core before any applier ran, so no
 * write is visible to a later effect's `when` in the same run. The applied
 * lists are merged back into effect order for the record.
 *
 * ## Log lines after the gestures, filings last of all
 *
 * A `log` effect writes one entry to the log (`lib/log-entries/write.ts`)
 * after the writes and gestures have run, so a line describing the run is
 * recorded after the run's changes. A `file` effect writes one document into a
 * store through `applyFileEffects` (`file-effects.ts`), last of all. Like the
 * gestures, each one's `when` was decided by the pure core, and its text
 * rendered there.
 *
 * ## Never throws
 *
 * The roll already happened and Pascal still announces. Each store's write is
 * individually try/caught (including `CharacterVaultUnavailableError` when a
 * vault disappears mid-run); a failed store logs a warning and its effects
 * drop from the applied list. One that failed because its store is frozen is
 * told as well (`onStoreShut`), and so is a document that found no free name
 * (`onNoFreeName`); the run service has the outcome say so.
 */

import { turnContainersOf, type WardrobeTurnContainers } from '@/lib/wardrobe/turn-containers';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { readCharacterVaultMetadataForWrite } from '@/lib/characters/vault/readers';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { writeGeneralState } from '@/lib/mount-index/general-state';
import { getErrorMessage } from '@/lib/error-utils';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { publishRealtime } from '@/lib/realtime/bus';
import { getAtPath, setAtPath } from '@/lib/state/state-paths';
import type { StateCascadeResult } from '@/lib/state/state-cascade';
import { writeLogEntry } from '@/lib/log-entries/write';
import {
  isApplicableFileEffect,
  isApplicableInventoryEffect,
  isApplicableLogEffect,
  isApplicableWardrobeEffect,
  isApplicableWriteEffect,
  type ResolvedEffect,
} from './custom-tools';
import { applyWardrobeEffects } from './wardrobe-effects';
import { applyInventoryEffects } from './inventory-effects';
import { applyFileEffects } from './file-effects';
import type { InventoryContext } from '@/lib/inventory/refs';
import { inferIncrement, UNIT_MS } from '@/lib/progressions/engine';
import {
  PROGRESSIONS_METADATA_KEY,
  ProgressionSchema,
  parseIsoInstant,
  type WritableProgressionField,
} from '@/lib/progressions/schema';

const CONTEXT = 'pascal.side-effects';

/** The four stores a state effect can land in. */
export type EffectTier = 'chat' | 'project' | 'group' | 'general';

/** One write or wardrobe change that actually landed — the shape `pascalMeta.effects` records. */
export interface AppliedEffect {
  /**
   * The effect's raw target ("state.encounter.count", "metadata.lockpick"), or
   * for a wardrobe change one of "wardrobe.wear" / "wardrobe.take_off" /
   * "wardrobe.clear_slot" (its `previous` / `next` are then the slots before
   * and a `WardrobeEffectRecord`), or for an Inventory change one of
   * "inventory.equip" / "inventory.unequip" / "inventory.pick_up" (the
   * equipped ids before, and an `InventoryEffectRecord`), or for a log line
   * "log" (its `next` is the entry's `{ id, message }`), or for a filing one
   * of "file.project" / "file.character" / "file.general" (its `next` is the
   * document's published `qtap://` address).
   */
  target: string;
  /** What the store held before, when it held anything. */
  previous?: unknown;
  /** What was written. */
  next: unknown;
  /** Which store a state write landed in. Absent on metadata writes. */
  tier?: EffectTier;
}

export interface ApplyCustomToolEffectsParams {
  userId: string;
  chatId: string;
  toolName: string;
  /** The core's resolved effects; skipped entries are ignored here. */
  effects: ResolvedEffect[];
  /**
   * The whole cascade — the RMW base for every state tier, as current as the
   * process allows (see the module header). null (the cascade could not be
   * read) → state effects skip fail-soft.
   */
  cascade: StateCascadeResult | null;
  /** The rolling character. null → metadata effects skip fail-soft. */
  characterId: string | null;
  /** The character's hydrated fact sheet — the metadata RMW base (see the module header). */
  metadataSnapshot: Record<string, unknown>;
  /**
   * Handed the whole fact sheet after it was written, so an entrance that runs
   * several tools from one reading of the character gives the next one the
   * sheet this one left.
   */
  onMetadataWritten?: (sheet: Record<string, unknown>) => void;
  /**
   * Told of each effect that was to land and was refused, because the document store
   * it goes to is frozen or being converted: the run's outcome must not stand as if it
   * had. An effect that is skipped by design (nobody rolled, no project) is not told.
   */
  onStoreShut?: (undone: EffectNotApplied) => void;
  /** Told of a document that was not filed because every name drawn for it was taken. */
  onNoFreeName?: () => void;
  /**
   * Epoch milliseconds at run start — the same reading `{{now}}` rendered
   * with. Every progression this run touches is stamped `updatedAt` with it,
   * so the character's next prompt reports the change regardless of cadence
   * (a re-armed cannon is announced immediately). Defaults to `Date.now()`.
   */
  nowMs?: number;
  /**
   * The turn's wardrobe containers (announcement set + history map), when the
   * run happens inside a model turn, so a wardrobe effect joins the turn's
   * single Aurora announcement and history entry. Absent → both happen at once.
   */
  pendingWardrobeAnnouncements?: Set<string>;
  pendingWardrobeHistory?: WardrobeTurnContainers['pendingWardrobeHistory'];
  /** The turn's pending Inventory changes — an inventory effect joins the turn's one Pascal line. */
  pendingInventoryAnnouncements?: WardrobeTurnContainers['pendingInventoryAnnouncements'];
  /** The run's Inventory context, when the entrance loaded one. */
  inventory?: InventoryContext | null;
  /**
   * What a `file` effect needs to know about the run it belongs to: the
   * tool's display title, the chat's project and title, and the rolling
   * character's name. Absent → filings skip, with a warning (an entrance that
   * applies effects must supply it).
   */
  filing?: {
    toolTitle: string;
    projectId: string | null;
    chatTitle: string | null;
    characterName: string | null;
  };
}

/** What a refused effect was, without the name of a key, a store or a file: the author may keep those from the table. */
export type EffectNotApplied = 'state' | 'metadata' | 'inventory' | 'file';

/** Every store an application may touch, for the ordered commit below. */
type Store = EffectTier | 'metadata';

/**
 * Apply a run's resolved effects. Returns the writes that landed, in effect
 * order, for `pascalMeta.effects`. Never throws.
 */
export async function applyCustomToolEffects(
  params: ApplyCustomToolEffectsParams
): Promise<AppliedEffect[]> {
  const { chatId, toolName, effects, characterId } = params;

  const writes = await applyWriteEffects(params, effects.filter(isApplicableWriteEffect));

  // Gestures after the writes have committed — see the module header.
  const gestures = effects.filter(isApplicableWardrobeEffect);
  const changes = gestures.length
    ? await applyWardrobeEffects({
        userId: params.userId,
        chatId,
        toolName,
        characterId,
        gestures,
        ...turnContainersOf(params),
      })
    : [];

  // Inventory gestures after the wardrobe's — see the module header.
  const inventoryGestures = effects.filter(isApplicableInventoryEffect);
  const carried = inventoryGestures.length
    ? await applyInventoryEffects({
        userId: params.userId,
        chatId,
        toolName,
        characterId,
        gestures: inventoryGestures,
        inventory: params.inventory,
        onStoreShut: params.onStoreShut,
        ...(params.pendingInventoryAnnouncements
          ? { pendingInventoryAnnouncements: params.pendingInventoryAnnouncements }
          : {}),
      })
    : [];

  // Log lines after the gestures — see the module header.
  const logged = await applyLogEffects(params, effects.filter(isApplicableLogEffect));

  // Filings last of all.
  const filed = await applyFilings(params, effects.filter(isApplicableFileEffect));

  if (changes.length === 0 && carried.length === 0 && logged.length === 0 && filed.length === 0) {
    return writes.map((w) => w.applied);
  }
  // Stable sort: entries of one effect keep their own order.
  return [...writes, ...changes, ...carried, ...logged, ...filed]
    .sort((a, b) => a.index - b.index)
    .map((w) => w.applied);
}

/** The filings: handed whole to their own applier, which never throws. */
async function applyFilings(
  params: ApplyCustomToolEffectsParams,
  applicable: Array<Extract<ResolvedEffect, { file: unknown }>>
): Promise<Array<{ index: number; applied: AppliedEffect }>> {
  if (applicable.length === 0) return [];
  if (!params.filing) {
    logger.warn('Custom tool filings skipped — the entrance supplied no filing context', {
      context: CONTEXT,
      chatId: params.chatId,
      tool: params.toolName,
      filings: applicable.length,
    });
    return [];
  }
  return applyFileEffects({
    userId: params.userId,
    chatId: params.chatId,
    toolName: params.toolName,
    toolTitle: params.filing.toolTitle,
    projectId: params.filing.projectId,
    chatTitle: params.filing.chatTitle,
    characterId: params.characterId,
    characterName: params.filing.characterName,
    nowMs: params.nowMs ?? Date.now(),
    onStoreShut: params.onStoreShut,
    onNoFreeName: params.onNoFreeName,
    filings: applicable,
  });
}

/**
 * The log lines: one entry each, against this chat and the rolling character
 * (null when nobody rolled — the line is still the operator's to keep). Each
 * write is its own try/catch; a failed one logs a warning and drops from the
 * applied list.
 */
async function applyLogEffects(
  params: ApplyCustomToolEffectsParams,
  applicable: Array<Extract<ResolvedEffect, { log: string }>>
): Promise<Array<{ index: number; applied: AppliedEffect }>> {
  const applied: Array<{ index: number; applied: AppliedEffect }> = [];
  for (const effect of applicable) {
    try {
      const entry = await writeLogEntry({ message: effect.log, chatId: params.chatId, characterId: params.characterId });
      applied.push({ index: effect.index, applied: { target: 'log', next: { id: entry.id, message: entry.message } } });
    } catch (error) {
      logger.warn('Custom tool log effect failed; skipped', {
        context: CONTEXT,
        chatId: params.chatId,
        tool: params.toolName,
        effectIndex: effect.index,
        error: getErrorMessage(error),
      });
    }
  }
  return applied;
}

/**
 * The value writes: folded into local working copies in effect order, then
 * committed at most once per touched store.
 */
async function applyWriteEffects(
  params: ApplyCustomToolEffectsParams,
  applicable: Array<Extract<ResolvedEffect, { target: unknown }>>
): Promise<Array<{ index: number; applied: AppliedEffect }>> {
  const { chatId, toolName, cascade, characterId } = params;
  const nowMs = params.nowMs ?? Date.now();
  if (applicable.length === 0) return [];

  // Local working copies — read once, mutated in effect order, committed once
  // per touched store. Sequential effects see each other's values through
  // these, never through a store re-read.
  const tiers = cascade
    ? {
        chat: { ...cascade.chatState },
        project: { ...cascade.projectState },
        group: { ...cascade.groupState },
        general: { ...cascade.generalState },
      }
    : null;
  const sheetEffects = applicable.filter(({ target }) => target.kind !== 'state');
  const sheet =
    characterId && sheetEffects.length > 0
      ? await factSheetBase(params, characterId, sheetEffects.map(({ target }) => target.raw))
      : null;
  let metadataNext: Record<string, unknown> | null = null;
  /** Progression ids this run touched, and what each held before it did. */
  const progressionsTouched = new Map<string, unknown>();

  const skip = (reason: string, detail: Record<string, unknown> = {}): void => {
    logger.debug('Custom tool effect not applied', { context: CONTEXT, chatId, tool: toolName, reason, ...detail });
  };

  /** Applications in effect order, each tagged with the store it rode. */
  const pending: Array<{ store: Store; index: number; entry: AppliedEffect }> = [];

  for (const effect of applicable) {
    const { target, value, index } = effect;

    if (target.kind === 'metadata') {
      if (!characterId) {
        // A run nobody made writes to nobody's sheet.
        skip('no rolling character, metadata effect skipped', { target: target.raw });
        continue;
      }
      if (!sheet) continue; // factSheetBase has logged why
      metadataNext ??= { ...sheet };
      const previous = metadataNext[target.key];
      metadataNext[target.key] = value;
      pending.push({
        store: 'metadata',
        index,
        entry: { target: target.raw, ...(previous !== undefined ? { previous } : {}), next: value },
      });
      continue;
    }

    if (target.kind === 'progress') {
      if (!characterId) {
        // Same asymmetry as a metadata write: a run nobody made re-arms
        // nobody's cannon.
        skip('no rolling character, progress effect skipped', { target: target.raw });
        continue;
      }
      if (!sheet) continue; // factSheetBase has logged why
      metadataNext ??= { ...sheet };
      const applied = applyProgressWrite(metadataNext, target.id, target.field, value, nowMs, progressionsTouched);
      if (!applied.ok) {
        skip(applied.reason, { target: target.raw });
        continue;
      }
      logger.debug('Custom tool progress effect folded', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        target: target.raw,
        previous: applied.previous,
        next: applied.next,
      });
      pending.push({
        store: 'metadata',
        index,
        entry: {
          target: target.raw,
          ...(applied.previous !== undefined ? { previous: applied.previous } : {}),
          next: applied.next,
        },
      });
      continue;
    }

    if (!tiers || !cascade) {
      skip('state cascade unavailable, state effect skipped', { target: target.raw });
      continue;
    }

    const first = target.path[0];

    // Underscore guard, re-checked at apply time — defense in depth behind the
    // load-time rejection in `parseEffectTarget`.
    if (typeof first === 'string' && first.startsWith('_')) {
      logger.warn('Custom tool effect refused — underscore-guarded state key', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        target: target.raw,
      });
      continue;
    }

    const tier = resolveTier(tiers, cascade, String(first));
    if (!tier) {
      logger.warn('Custom tool state effect skipped — its key may live in a state tier that could not be read', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        target: target.raw,
        unreadableTiers: cascade.unreadableTiers,
      });
      continue;
    }
    const store = tiers[tier];
    const previous = getAtPath(store, target.path);
    setAtPath(store, target.path, value);
    pending.push({
      store: tier,
      index,
      entry: { target: target.raw, ...(previous !== undefined ? { previous } : {}), next: value, tier },
    });
  }

  // Post-validation. A progression that came out of this run's writes in a
  // state the schema refuses (an `endTime` no longer after its `startTime` is
  // the obvious one) has its entry restored to what it was and every write
  // that touched it struck from the applied list. The roll still stands.
  const droppedProgressions = new Set<string>();
  if (metadataNext && progressionsTouched.size > 0) {
    const record = (metadataNext[PROGRESSIONS_METADATA_KEY] ?? {}) as Record<string, unknown>;
    for (const [id, previous] of progressionsTouched) {
      const entry = record[id];
      // A removal leaves nothing to validate — an absent progression is a
      // perfectly legal outcome, and the only one `remove` can produce.
      if (entry === undefined) continue;
      const result = ProgressionSchema.safeParse(entry);
      if (result.success) continue;

      droppedProgressions.add(id);
      logger.warn('Custom tool progress writes dropped — the result would not validate', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        progressionId: id,
        issue: result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '),
      });
      if (previous === undefined) delete record[id];
      else record[id] = previous;
    }
    // Every touched entry may have been rolled back; don't leave an empty
    // reserved key behind where the character had none.
    if (Object.keys(record).length === 0) delete metadataNext[PROGRESSIONS_METADATA_KEY];
  }

  const survived = (entry: AppliedEffect): boolean => {
    if (!entry.target.startsWith('progress.')) return true;
    const rest = entry.target.slice('progress.'.length);
    return !droppedProgressions.has(rest.slice(0, rest.indexOf('.')));
  };

  // Commit — at most one write per touched store, each individually fail-soft.
  const touched = new Set<Store>(pending.filter((p) => survived(p.entry)).map((p) => p.store));
  const failed = new Set<Store>();
  const repos = getRepositories();

  const commit = async (store: Store, write: () => Promise<unknown>): Promise<void> => {
    if (!touched.has(store)) return;
    try {
      // Null says that the record has gone. In the job child a write is
      // buffered and answers undefined.
      if ((await write()) === null) throw new Error('The record is gone');
    } catch (error) {
      failed.add(store);
      if (isStoreShut(error)) params.onStoreShut?.(store === 'metadata' ? 'metadata' : 'state');
      logger.warn('Custom tool effect write failed; those effects were dropped', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        store,
        error: getErrorMessage(error),
      });
    }
  };

  await commit('chat', () => repos.chats.update(chatId, { state: tiers!.chat }));
  await commit('project', () => repos.projects.update(cascade!.projectId!, { state: tiers!.project }));
  await commit('group', () => repos.groups.update(cascade!.groupTier.appliedGroupId!, { state: tiers!.group }));
  await commit('general', () => writeGeneralState(tiers!.general));
  await commit('metadata', () => repos.characters.update(characterId!, { metadata: metadataNext! }));
  if (touched.has('metadata') && !failed.has('metadata')) {
    params.onMetadataWritten?.(metadataNext!);
    // The repository announces only creates and deletes, so an open character
    // page would keep the old sheet (#872). A no-op in the job child, whose
    // committed batch is announced by the parent.
    publishRealtime('characters', characterId!);
  }

  const applied = pending.filter((p) => !failed.has(p.store) && survived(p.entry));

  if (applied.length > 0) {
    logger.debug('Custom tool effects applied', {
      context: CONTEXT,
      chatId,
      tool: toolName,
      applied: applied.map((p) => p.entry.target),
    });
  }

  return applied.map((p) => ({ index: p.index, applied: p.entry }));
}

/**
 * The sheet this run's metadata and progress effects are set on, or null, with
 * a warning, when `metadata.json` cannot be used: writing would erase it.
 *
 * The caller's snapshot is the base. When it is empty and the file is not, the
 * snapshot's own reading failed (or the file was mended since), so the
 * character is read again. That goes through the repository and not the file:
 * in the job child it also answers with a sheet an earlier run left empty.
 */
async function factSheetBase(
  params: ApplyCustomToolEffectsParams,
  characterId: string,
  targets: string[]
): Promise<Record<string, unknown> | null> {
  const { chatId, toolName, metadataSnapshot } = params;
  let reason: string;
  try {
    const base = await withStrictRepositoryFailures(async () => {
      const { characters } = getRepositories();
      const row = await characters.findByIdRaw(characterId);
      if (!row) return 'the character no longer exists';
      const vaultId = row.characterDocumentMountPointId;
      const held = vaultId ? await readCharacterVaultMetadataForWrite(vaultId, characterId) : {};
      if (!held) return 'metadata.json is not a JSON object';
      if (Object.keys(metadataSnapshot).length > 0 || Object.keys(held).length === 0) return metadataSnapshot;
      logger.debug('Custom tool fact sheet read again: the snapshot was empty and the file is not', {
        context: CONTEXT,
        chatId,
        tool: toolName,
        characterId,
      });
      return (await characters.findById(characterId))?.metadata ?? {};
    });
    if (typeof base !== 'string') return base;
    reason = base;
  } catch (error) {
    reason = getErrorMessage(error);
  }
  logger.warn('Custom tool fact-sheet effects skipped — the sheet could not be read, and writing would erase it', {
    context: CONTEXT,
    chatId,
    tool: toolName,
    characterId,
    targets,
    error: reason,
  });
  return null;
}

/** The default span a created-on-write progression gets: an hour from now. */
const CREATED_PROGRESSION_SPAN_MS = UNIT_MS.hour;

/** What one folded progress write did, or why it did nothing. */
type ProgressWriteResult =
  | { ok: true; previous: unknown; next: unknown }
  | { ok: false; reason: string };

/**
 * Fold one `progress.<id>.<field>` write into the local metadata copy.
 *
 * Creates the progression when the id is new, with defaults chosen so a
 * countdown a tool armed out of nothing is immediately reportable: the id as
 * its name, now as its start, an hour out as its end, and the increment
 * INFERRED from the resulting span. Because effects see each other through
 * this same copy, an `endTime` written first and a `startTime` second both
 * land, and the increment is re-inferred each time either moves — so
 * `{{now}}` / `{{now}} + 600000` yields a recharge that speaks in minutes
 * without the author saying so.
 *
 * Time fields take a NUMBER (epoch milliseconds, the `{{now}} + 600000` idiom)
 * or an ISO string, and normalise to ISO on write.
 *
 * Never throws: a value of the wrong shape declines the write, and the caller
 * logs it as a skip.
 */
function applyProgressWrite(
  metadataNext: Record<string, unknown>,
  id: string,
  field: WritableProgressionField,
  value: unknown,
  nowMs: number,
  touched: Map<string, unknown>
): ProgressWriteResult {
  const existingRecord = metadataNext[PROGRESSIONS_METADATA_KEY];
  const record: Record<string, unknown> =
    typeof existingRecord === 'object' && existingRecord !== null && !Array.isArray(existingRecord)
      ? { ...(existingRecord as Record<string, unknown>) }
      : {};
  metadataNext[PROGRESSIONS_METADATA_KEY] = record;

  // Remember the PRE-RUN entry the first time this run touches this id, so a
  // post-validation rollback restores what the character actually had rather
  // than a half-written intermediate.
  if (!touched.has(id)) touched.set(id, record[id]);

  if (field === 'remove') {
    // Only a truthy write removes: `progress.cannon.remove = false` is most
    // naturally read as "don't remove it", and silently deleting there would
    // be a nasty surprise.
    if (value !== true) return { ok: false, reason: 'progress remove effect wrote a value other than true' };
    const previous = record[id];
    if (previous === undefined) return { ok: false, reason: 'progress remove effect names no such progression' };
    delete record[id];
    return { ok: true, previous, next: null };
  }

  const before = record[id];
  const entry: Record<string, unknown> =
    typeof before === 'object' && before !== null && !Array.isArray(before)
      ? { ...(before as Record<string, unknown>) }
      : {
          name: id,
          startTime: new Date(nowMs).toISOString(),
          endTime: new Date(nowMs + CREATED_PROGRESSION_SPAN_MS).toISOString(),
          timeIncrement: inferIncrement(CREATED_PROGRESSION_SPAN_MS),
        };

  const previous = readProgressionField(entry, field);

  if (field === 'startTime' || field === 'endTime') {
    const iso = normaliseInstant(value);
    if (iso === null) {
      return { ok: false, reason: 'progress time effect wrote neither epoch milliseconds nor an ISO instant' };
    }
    entry[field] = iso;
  } else if (field.startsWith('quantity.')) {
    const quantityKey = field.slice('quantity.'.length);
    const existingQuantity = entry.quantity;
    const quantity: Record<string, unknown> =
      typeof existingQuantity === 'object' && existingQuantity !== null && !Array.isArray(existingQuantity)
        ? { ...(existingQuantity as Record<string, unknown>) }
        : { total: 1, unit: 'units', precision: 1 };
    quantity[quantityKey] = value;
    entry.quantity = quantity;
  } else {
    entry[field] = value;
  }

  // A moved boundary re-infers the increment ONLY on an entry this RUN
  // created: an author who chose 'week' keeps 'week' when a tool nudges a due
  // date, but a countdown minted from nothing has nobody's choice to respect.
  //
  // The test is the PRE-RUN entry, not `before` — by the second effect of a
  // `startTime` then `endTime` pair, `before` is the entry the first effect
  // just minted, and reading it would freeze the increment at the default
  // hour's 'minute' however long the span turned out to be.
  const createdThisRun = touched.get(id) === undefined;
  if (createdThisRun && (field === 'startTime' || field === 'endTime')) {
    const start = parseIsoInstant(entry.startTime);
    const end = parseIsoInstant(entry.endTime);
    if (Number.isFinite(start) && Number.isFinite(end)) entry.timeIncrement = inferIncrement(end - start);
  }

  // Stamped on every touched entry so the next prompt reports the change
  // regardless of cadence — cadence rule 2.
  entry.updatedAt = new Date(nowMs).toISOString();
  record[id] = entry;

  return { ok: true, previous, next: readProgressionField(entry, field) };
}

/** Read one writable field off a progression entry, `quantity.x` included. */
function readProgressionField(entry: Record<string, unknown>, field: WritableProgressionField): unknown {
  if (!field.startsWith('quantity.')) return entry[field];
  const quantity = entry.quantity;
  if (typeof quantity !== 'object' || quantity === null || Array.isArray(quantity)) return undefined;
  return (quantity as Record<string, unknown>)[field.slice('quantity.'.length)];
}

/**
 * A time an effect wrote, as ISO. Epoch milliseconds (what `{{now}} + 600000`
 * evaluates to) and an ISO string are both accepted and both stored as ISO, so
 * the file stays readable however the tool expressed itself.
 */
function normaliseInstant(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === 'string') {
    const ms = parseIsoInstant(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

/**
 * "Write where it lives": the first tier, in cascade-precedence order, whose
 * top-level object already carries the key. Found nowhere → the chat tier.
 * Null when the search meets an unreadable tier first: where the key lives is
 * then unknown. That is asked before the tier's keys are, because a group tier
 * can hold the one group that loaded while another did not.
 */
function resolveTier(
  tiers: Record<EffectTier, Record<string, unknown>>,
  cascade: StateCascadeResult,
  firstSegment: string
): EffectTier | null {
  const unreadable = new Set<EffectTier>(cascade.unreadableTiers);
  const searchable: EffectTier[] = ['chat'];
  if (cascade.projectId) searchable.push('project');
  if (cascade.groupTier.status === 'single' || unreadable.has('group')) searchable.push('group');
  searchable.push('general');

  for (const tier of searchable) {
    if (unreadable.has(tier)) return null;
    if (Object.prototype.hasOwnProperty.call(tiers[tier], firstSegment)) return tier;
  }
  return 'chat';
}
