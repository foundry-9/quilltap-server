/**
 * Wardrobe Type Definitions
 *
 * Contains schemas for the modular wardrobe system: wardrobe items,
 * equipped outfit slots, and per-chat equipped state.
 *
 * Slots hold arrays of wardrobe item IDs — multiple items per slot are allowed
 * (e.g. a t-shirt under a sweater). Wardrobe items can also be composites
 * ("outfits" to the user — items referencing other items via
 * `componentItemIds`). A composite dissolves into its leaves as it goes on,
 * so equipped state holds garments; an outfit worn before 4.8.1 may still
 * sit there as its own id, which read-time expansion covers.
 *
 * @module schemas/wardrobe.types
 */

import { z } from 'zod';
import { isValidWardrobeFolderPath, WARDROBE_FOLDER_MAX_DEPTH } from '@/lib/wardrobe/folders';
import { STANDARD_PRONOUN_SUBJECTS } from '@/lib/characters/pronoun-presets';
import {
  UUIDSchema,
  TimestampSchema,
} from './common.types';
// ============================================================================
// WARDROBE ITEM TYPES
// ============================================================================

/**
 * All valid wardrobe slot types, in canonical order (types arrays, frontmatter,
 * bundle sorting, and UI slot rows all follow this order). Append new slots at
 * the END — inserting mid-list rewrites every serialized `types` array and
 * reorders existing UI.
 */
export const WARDROBE_SLOT_TYPES = ['top', 'bottom', 'footwear', 'accessories', 'hair'] as const;

/** Coverage slot types for wardrobe items (derived — never restate the list) */
export const WardrobeItemTypeEnum = z.enum(WARDROBE_SLOT_TYPES);
export type WardrobeItemType = z.infer<typeof WardrobeItemTypeEnum>;

/** Per-slot presentation and semantics metadata. One place to describe a slot. */
export interface WardrobeSlotMeta {
  /** Singular display label ("Hair") */
  label: string;
  /** Group-header label in the item editor ("Tops", "Hair") */
  groupLabel: string;
  /** qt-* badge class for this slot's chip */
  badgeClass: string;
  /**
   * True for garment slots that participate in nudity semantics; false for
   * styling slots (hair). Drives naked collapses and deliberate-unclothed
   * detection.
   */
  isClothing: boolean;
  /**
   * Whether an EMPTY slot is reported at all — to an LLM, to an image model, or
   * to the user.
   *
   * True for garment slots, where emptiness is real information: an empty top
   * means "topless", an empty footwear slot means "barefoot".
   *
   * False for styling slots ("unreported-if-blank"). An empty `hair` slot does
   * NOT mean the character has no hair — it means their hair is in its natural,
   * unstyled state, which the physical description already covers. Saying
   * anything at all about it invites a model to render a bald character or to
   * narrate the absence. Every surface that lists slots must SKIP an empty
   * unreported-if-blank slot entirely rather than emitting a phrase, a label,
   * or an "(empty)" marker for it.
   *
   * Use {@link isSlotReportedWhenEmpty} at reporting sites rather than testing
   * slot names.
   */
  reportWhenEmpty: boolean;
  /**
   * Phrase rendered when a *reported* slot is empty. Non-null exactly when
   * `reportWhenEmpty` is true; null for unreported-if-blank slots, which
   * render nothing.
   */
  emptyFallback: string | null;
}

export const WARDROBE_SLOT_META: Record<WardrobeItemType, WardrobeSlotMeta> = {
  top:         { label: 'Top',         groupLabel: 'Tops',        badgeClass: 'qt-badge-wardrobe-top',         isClothing: true,  reportWhenEmpty: true,  emptyFallback: 'topless' },
  bottom:      { label: 'Bottom',      groupLabel: 'Bottoms',     badgeClass: 'qt-badge-wardrobe-bottom',      isClothing: true,  reportWhenEmpty: true,  emptyFallback: 'bottomless' },
  footwear:    { label: 'Footwear',    groupLabel: 'Footwear',    badgeClass: 'qt-badge-wardrobe-footwear',    isClothing: true,  reportWhenEmpty: true,  emptyFallback: 'barefoot' },
  accessories: { label: 'Accessories', groupLabel: 'Accessories', badgeClass: 'qt-badge-wardrobe-accessories', isClothing: true,  reportWhenEmpty: true,  emptyFallback: 'no accessories' },
  hair:        { label: 'Hair',        groupLabel: 'Hair',        badgeClass: 'qt-badge-wardrobe-hair',        isClothing: false, reportWhenEmpty: false, emptyFallback: null },
};

/** Slots that count as clothing for nudity/undress semantics. */
export const CLOTHING_SLOT_TYPES: readonly WardrobeItemType[] =
  WARDROBE_SLOT_TYPES.filter((s) => WARDROBE_SLOT_META[s].isClothing);

/**
 * "Top, Bottom, Footwear" — a slot list as display labels, in canonical slot
 * order. Every garment list that prints a slot list calls this, so they agree
 * on labels rather than raw keys. Unknown entries are ignored.
 */
export function formatSlotLabels(types: readonly string[]): string {
  return WARDROBE_SLOT_TYPES.filter((s) => types.includes(s))
    .map((s) => WARDROBE_SLOT_META[s].label)
    .join(', ');
}

/**
 * True when an empty `slot` should still be reported (as a phrase, a label, or
 * an "(empty)" marker). False for unreported-if-blank slots — skip them.
 *
 * Call this at every site that enumerates slots for an LLM, an image model, or
 * the reader. See {@link WardrobeSlotMeta.reportWhenEmpty}.
 */
export function isSlotReportedWhenEmpty(slot: WardrobeItemType): boolean {
  return WARDROBE_SLOT_META[slot].reportWhenEmpty;
}

/**
 * Slots that vanish from every report when empty (today: `hair`).
 */
export const UNREPORTED_IF_BLANK_SLOT_TYPES: readonly WardrobeItemType[] =
  WARDROBE_SLOT_TYPES.filter((s) => !WARDROBE_SLOT_META[s].reportWhenEmpty);

// ============================================================================
// PRONOUN GUIDANCE
// ============================================================================

/**
 * One value of an item's pronoun guidance: a standard pronoun set from
 * Aurora's picker, named by its subject (`he`, `she`, `they`, `it`).
 */
export const PronounGuidanceEnum = z.enum(STANDARD_PRONOUN_SUBJECTS);
export type PronounGuidance = z.infer<typeof PronounGuidanceEnum>;

/**
 * Which characters an item is offered to, by pronouns. Empty or absent means
 * everyone. Matching and normalising live in `lib/wardrobe/pronoun-guidance.ts`.
 */
export const PronounGuidanceListSchema = z.array(PronounGuidanceEnum);

/**
 * One change to an item's pronoun guidance, as the Wardrobe row menu makes it:
 * tick a set, untick a set, or clear the list ("Everyone"). A delta, not a
 * list — applied by `applyPronounGuidanceChange` (`lib/wardrobe/pronoun-guidance.ts`).
 */
export const PronounGuidanceChangeSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), subject: PronounGuidanceEnum }),
  z.object({ op: z.literal('remove'), subject: PronounGuidanceEnum }),
  z.object({ op: z.literal('clear') }),
]);
export type PronounGuidanceChange = z.infer<typeof PronounGuidanceChangeSchema>;

/** Whether a guidance change also reaches an outfit's same-wardrobe pieces. */
export const PronounGuidanceComponentModeSchema = z.enum(['apply', 'none']);
export type PronounGuidanceComponentMode = z.infer<typeof PronounGuidanceComponentModeSchema>;

// ============================================================================
// WARDROBE FOLDERS
// ============================================================================

/**
 * A folder path relative to `Wardrobe/` in normal form: `''` for the root,
 * otherwise sanitised segments joined by `/`, at most
 * {@link WARDROBE_FOLDER_MAX_DEPTH} deep, never `images`. Rules and helpers
 * live in `lib/wardrobe/folders.ts`. Request bodies take any string and
 * normalise it there (`normalizeWardrobeFolderPath`); this schema states the
 * shape an item carries.
 */
export const WardrobeFolderPathSchema = z
  .string()
  .max(900)
  .refine(isValidWardrobeFolderPath, {
    message: `Wardrobe folder must be a clean path of at most ${WARDROBE_FOLDER_MAX_DEPTH} segments, none named "images"`,
  });

/**
 * A folder as a request body carries it: any string up to the path cap,
 * normalised (and refused when it can't be) by `normalizeWardrobeFolderPath`.
 */
const WardrobeFolderInputSchema = z.string().max(900);

// ============================================================================
// WARDROBE ITEM API SCHEMAS (single source for create + update routes)
// ============================================================================

/**
 * The editable field set shared by the project-wardrobe create and update
 * endpoints. `createWardrobeSchema` uses these required fields as-is;
 * `updateWardrobeSchema` is `.partial()` of this so every field becomes
 * optional for PATCH/PUT-style updates.
 */
export const wardrobeItemFieldsSchema = z.object({
  title: z.string().min(1, 'Title is required'),
  description: z.string().nullable().optional(),
  /** Plain-text image-generation cue; preferred over title in image prompts. */
  imagePrompt: z.string().nullable().optional(),
  types: z.array(WardrobeItemTypeEnum).min(1, 'At least one type is required'),
  appropriateness: z.string().nullable().optional(),
  isDefault: z.boolean().optional(),
  /** The operator's star: a starred item leads every list it appears in. */
  starred: z.boolean().optional(),
  /** IDs of other items this composite bundles. Empty/omitted = leaf item. */
  componentItemIds: z.array(z.string()).optional(),
  /** Clear the designated slots on wear instead of layering (composites and leaves alike). */
  replace: z.boolean().optional(),
  /** Pronoun guidance: who the item is offered to. Empty = everyone. */
  pronounGuidance: PronounGuidanceListSchema.optional(),
  /**
   * Folder under `Wardrobe/` to file the item in. Create defaults to the root;
   * update leaves the folder unchanged when omitted.
   */
  folder: WardrobeFolderInputSchema.optional(),
});

/** Body schema for creating a project wardrobe item (required fields). */
export const createWardrobeSchema = wardrobeItemFieldsSchema;

/**
 * Body schema for updating a project or group wardrobe item (all fields
 * optional), plus the `archived` boolean the item routes translate into
 * `archivedAt` via `archivedPatch` (`lib/mount-index/item-rules`).
 */
export const updateWardrobeSchema = wardrobeItemFieldsSchema.partial().extend({
  archived: z.boolean().optional(),
  /**
   * Choose the item's current picture among its OWN images. Update-only — a
   * create body never carries it — and the item routes refuse a file that is
   * not linked to the item (`assertItemImageChoice`, `lib/wardrobe/item-images.ts`).
   */
  imageFileId: UUIDSchema.nullable().optional(),
});

/** `POST …/wardrobe?action=create-folder` / `delete-folder` body. */
export const wardrobeFolderPathSchema = z.object({
  path: WardrobeFolderInputSchema.min(1, 'A folder path is required'),
});

/** `POST …/wardrobe?action=rename-folder` body: the folder, and its new last segment. */
export const renameWardrobeFolderSchema = z.object({
  path: WardrobeFolderInputSchema.min(1, 'A folder path is required'),
  name: z.string().min(1, 'A folder name is required').max(200),
});

/**
 * What travels with an outfit filed into a folder (`move-items` / `copy-items`):
 * its same-wardrobe components moved, copied, or left where they are.
 */
export const WardrobeFolderComponentModeSchema = z.enum(['move', 'copy', 'none']);

/**
 * `POST …/wardrobe?action=move-items` body: file every item into `folder`
 * (`''` = root). `components` (default `none`) brings composites' components along.
 */
export const moveWardrobeItemsSchema = z.object({
  itemIds: z.array(z.string().min(1)).min(1, 'At least one item is required').max(500),
  folder: WardrobeFolderInputSchema,
  components: WardrobeFolderComponentModeSchema.optional(),
});

/**
 * `POST …/wardrobe?action=copy-items` body: copy every item into `folder`.
 * `components` is `copy` or `none` (default) — a copy cannot move the pieces
 * its original still wears.
 */
export const copyWardrobeItemsSchema = z.object({
  itemIds: z.array(z.string().min(1)).min(1, 'At least one item is required').max(500),
  folder: WardrobeFolderInputSchema,
  components: z.enum(['copy', 'none']).optional(),
});

/**
 * `POST /api/v1/characters/[id]/wardrobe?action=optimize-image-prompts` body:
 * optionally limit the review to these items (default: every garment the
 * character owns that is neither archived nor a composite).
 */
export const optimizeWardrobeImagePromptsSchema = z.object({
  itemIds: z.array(z.string().min(1)).max(1000).optional(),
});

/**
 * `POST /api/v1/characters/[id]/wardrobe?action=apply-image-prompts` body: the
 * recommendations the operator chose, each clamped to the cap on write.
 */
export const applyWardrobeImagePromptsSchema = z.object({
  changes: z
    .array(z.object({ itemId: z.string().min(1), imagePrompt: z.string().max(2000) }))
    .min(1, 'At least one change is required')
    .max(1000),
});

/**
 * `POST …/wardrobe?action=pronoun-guidance` body: apply one guidance `change`
 * to every named item, and with `components: 'apply'` to the same-wardrobe
 * pieces of those that are outfits (`changePronounGuidance`).
 */
export const changePronounGuidanceSchema = z.object({
  itemIds: z.array(z.string().min(1)).min(1, 'At least one item is required').max(1000),
  change: PronounGuidanceChangeSchema,
  components: PronounGuidanceComponentModeSchema.default('none'),
});

/** `POST …/wardrobe?action=duplicate` body: the item to copy beside itself. */
export const duplicateWardrobeItemSchema = z.object({
  itemId: z.string().min(1, 'itemId is required'),
});

// ============================================================================
// WARDROBE ITEM
// ============================================================================

export const WardrobeItemSchema = z.object({
  id: UUIDSchema,
  /** Character this item belongs to. Null = archetype (shared across characters). */
  characterId: UUIDSchema.nullable().optional(),
  title: z.string().min(1),
  description: z.string().nullable().optional(),
  /**
   * Optional plain-text phrase fed to image-generation pipelines (avatar +
   * Lantern scene) IN PLACE OF the title when present; falls back to `title`
   * when absent/empty. Unlike `description` (human prose / Markdown, stripped
   * from image prompts), this is a short, literal visual cue meant for a
   * diffusion model — e.g. "intricate dense burnished-gold circular rank glyph
   * on the shoulder". Keep it terse; it is joined into a comma-separated outfit
   * list. Never Markdown.
   */
  imagePrompt: z.string().nullable().optional(),
  /** Coverage tags — which slots this item covers (e.g., ["top"], ["top","bottom"] for a dress) */
  types: z.array(WardrobeItemTypeEnum).min(1),
  /**
   * Other wardrobe items this item is composed of. Empty = leaf item.
   * Cycles (direct or transitive self-reference) are rejected at save time
   * by the folder writer (`wardrobe-writes.ts`) and dropped at read time by
   * the vault parser.
   */
  componentItemIds: z.array(UUIDSchema).default([]),
  /** Context tags for when this item is appropriate (e.g., "casual", "formal", "intimate") */
  appropriateness: z.string().nullable().optional(),
  /** Whether this item is part of the character's default outfit */
  isDefault: z.boolean().default(false),
  /**
   * The operator's star. A starred item (an outfit too) leads every list it
   * appears in, whatever the list is sorted by. Display only: no model hears
   * of it and it changes nothing about what a character can wear. Absent =
   * not starred. Frontmatter key `starred`, written only when true.
   */
  starred: z.boolean().optional(),
  /**
   * Behaviour on wear. `false`/absent (the default) = additive: the item (or
   * a composite's components) layers onto whatever already occupies its
   * slots, clearing nothing. `true` = the item clears every slot it
   * designates (its `types`) first — a full-outfit swap, a "clear everything"
   * composite like Naked, or a leaf that always replaces what's there.
   */
  replace: z.boolean().default(false),
  /**
   * Pronoun guidance — the standard pronoun sets this item is meant for. A
   * pronoun-aware listing (the default for the `wardrobe_*` tools, the
   * "Let character choose" pass and the Wardrobe UI) offers the item only to
   * characters whose pronouns are one of these. Empty or absent = offered to
   * everyone; a character with custom or unset pronouns is offered
   * everything. Guidance never stops an item being worn when asked for by
   * name. Frontmatter key `pronounGuidance`.
   */
  pronounGuidance: PronounGuidanceListSchema.optional(),
  /** Provenance tracking for items migrated from legacy clothingRecords */
  migratedFromClothingRecordId: UUIDSchema.nullable().optional(),
  /**
   * The item's current picture — a `files` row linked to this item. The
   * history is every IMAGE file `linkedTo` the item, never a frontmatter list.
   * Written only by the images route (generate / upload / set-current /
   * delete-image) or a PUT that chooses among the item's own images.
   */
  imageFileId: UUIDSchema.nullable().optional(),
  /** When the item was archived (null = active) */
  archivedAt: TimestampSchema.nullable().optional(),
  /**
   * Folder path relative to `Wardrobe/`; `''` = root. Derived from the file's
   * path on read and written back as the path on projection — never stored
   * in frontmatter. The operator's filing only: it carries no meaning for
   * what a character can wear.
   */
  folder: WardrobeFolderPathSchema.default(''),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type WardrobeItem = z.infer<typeof WardrobeItemSchema>;

// ============================================================================
// EQUIPPED OUTFIT STATE
// ============================================================================

/**
 * Per-character equipped slots. Each slot holds an array of wardrobe item IDs;
 * multiple items per slot represent layering (t-shirt + sweater). Composites
 * dissolve into their leaves as they go on; a legacy composite id is expanded
 * at read time.
 */
const equippedSlotArray = () => z.array(UUIDSchema).default([]);

export const EquippedSlotsSchema = z.object({
  top: equippedSlotArray(),
  bottom: equippedSlotArray(),
  footwear: equippedSlotArray(),
  accessories: equippedSlotArray(),
  hair: equippedSlotArray(),
} satisfies Record<WardrobeItemType, ReturnType<typeof equippedSlotArray>>);

export type EquippedSlots = z.infer<typeof EquippedSlotsSchema>;

/** Per-chat equipped outfit state, keyed by characterId */
export type EquippedOutfitState = Record<string, EquippedSlots>;

// ============================================================================
// OUTFIT SELECTION (for new chat creation)
// ============================================================================

export const OutfitSelectionModeEnum = z.enum(['default', 'manual', 'llm_choose', 'none', 'previous_chat']);
export type OutfitSelectionMode = z.infer<typeof OutfitSelectionModeEnum>;

export const OutfitSelectionSchema = z.object({
  characterId: UUIDSchema,
  mode: OutfitSelectionModeEnum,
  /** Manual slot selections — only used when mode is 'manual' */
  slots: EquippedSlotsSchema.optional(),
  /**
   * 'manual' only: bundles the composer dissolved into `slots` (an outfit
   * picked from the quick-pick), so the wear ledger can credit the outfit as
   * worn. Validated and expanded server-side.
   */
  wornBundleIds: z.array(z.string().min(1)).optional(),
});

export type OutfitSelection = z.infer<typeof OutfitSelectionSchema>;

// ============================================================================
// HELPERS
// ============================================================================

/**
 * Build a full per-slot record by asking `fn` for each slot's value, in
 * canonical slot order. The one place a `Record<WardrobeItemType, T>` is
 * assembled — every "empty slots" / "clone slots" / "titles per slot" builder
 * is a one-line call to this, so a new slot appears everywhere at once.
 */
export function bySlot<T>(fn: (slot: WardrobeItemType) => T): Record<WardrobeItemType, T> {
  return Object.fromEntries(WARDROBE_SLOT_TYPES.map((s) => [s, fn(s)])) as Record<WardrobeItemType, T>;
}

/** Fresh all-empty equipped slots. Prefer this over spreading EMPTY_EQUIPPED_SLOTS. */
export function makeEmptyEquippedSlots(): EquippedSlots {
  return bySlot<string[]>(() => []);
}

/** Empty equipped slots (all empty arrays) — kept for existing call sites. */
export const EMPTY_EQUIPPED_SLOTS: EquippedSlots = makeEmptyEquippedSlots();

/** Deep-ish clone (fresh arrays per slot). Tolerates missing keys on raw JSON. */
export function cloneEquippedSlots(slots: EquippedSlots): EquippedSlots {
  return bySlot((s) => [...(slots[s] ?? [])]);
}

/** Every item id equipped in any slot, deduplicated. Tolerates missing keys. */
export function allEquippedItemIds(slots: EquippedSlots): string[] {
  return Array.from(new Set(WARDROBE_SLOT_TYPES.flatMap((s) => slots[s] ?? [])));
}

/**
 * Coerce a raw stored slot bag into a full five-slot `EquippedSlots`.
 *
 * `equippedOutfit` is unconstrained JSON and slots were added over time (the
 * hair slot arrived after real instances were already writing four-key rows),
 * so anything read back off a chat row may be missing keys entirely. Every
 * slot in `EquippedSlotsSchema` is `.default([])`, which makes the parse the
 * canonical repair — this is the one place that performs it, so a legacy row
 * reads as an empty slot rather than an `undefined` the readers then iterate.
 *
 * Malformed values (a non-array slot, a non-string entry) fall back to a
 * key-by-key salvage rather than discarding the whole bag: what is still
 * legible survives, the rest becomes an empty slot.
 */
export function normalizeEquippedSlots(raw: unknown): EquippedSlots {
  const parsed = EquippedSlotsSchema.safeParse(raw ?? {});
  if (parsed.success) {
    return parsed.data;
  }

  const bag = (raw ?? {}) as Record<string, unknown>;
  return bySlot((slot) => {
    const value = bag[slot];
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  });
}


/**
 * True when the item is a composite (an outfit): it gathers other items via
 * `componentItemIds`. The one spelling of the check — client and server.
 */
export function isComposite(item: { componentItemIds?: readonly string[] | null }): boolean {
  return (item.componentItemIds?.length ?? 0) > 0;
}

/**
 * A copy of `slots` with `itemId` appended to `slot` (layering). No-op copy
 * when the id is already there.
 */
export function addIdToSlot(slots: EquippedSlots, slot: WardrobeItemType, itemId: string): EquippedSlots {
  const next = cloneEquippedSlots(slots);
  if (!next[slot].includes(itemId)) next[slot] = [...next[slot], itemId];
  return next;
}

/**
 * A copy of `slots` with `itemId` filtered out of `slot`; with `itemId`
 * omitted, the slot is cleared.
 */
export function removeIdFromSlot(slots: EquippedSlots, slot: WardrobeItemType, itemId?: string): EquippedSlots {
  const next = cloneEquippedSlots(slots);
  next[slot] = itemId === undefined ? [] : next[slot].filter((id) => id !== itemId);
  return next;
}

/** True when two slot bags hold the same ids in the same order, slot by slot. */
export function equippedSlotsEqual(a: EquippedSlots, b: EquippedSlots): boolean {
  return WARDROBE_SLOT_TYPES.every((slot) => {
    const x = a[slot] ?? [];
    const y = b[slot] ?? [];
    return x.length === y.length && x.every((id, i) => id === y[i]);
  });
}
