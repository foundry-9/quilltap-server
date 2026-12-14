/**
 * Disguise schemas — the outward facts of a person who does not exist, one
 * Markdown file per disguise under a tier's `Disguises/` folder.
 *
 * On disk: YAML frontmatter for the short fields ({@link DISGUISE_FRONTMATTER_KEYS},
 * schema order), then four fixed second-level headings for the prose —
 * `## Identity`, `## Description`, `## Physical description`,
 * `## Notes for the wearer`. Identity is the frontmatter `id`, never the path.
 *
 * A disguise replaces every outward fact of its wearer: a field left empty is
 * empty for the room. Design of record: `docs/developer/features/complete/disguises.md`.
 *
 *   - **{@link DisguiseEntrySchema}** — the full disguise, every field present.
 *   - **{@link DisguiseRecord}** — a parsed file with its `folder` and current
 *     `fileStem`: what a tier's folder holds and the writer projects.
 *   - **{@link DisguiseSnapshotSchema}** — what a wearing keeps of it, taken at
 *     put-on and stored in the chat's ledger.
 *
 * Client-safe. The published mirror is `public/schemas/qtap-disguise.schema.json`.
 *
 * @module schemas/disguise.types
 */

import { z } from 'zod';
import { DISGUISES_FOLDER, DISGUISES_FOLDER_MAX_DEPTH, isValidDisguiseFolderPath } from '@/lib/disguises/folders';
import { PHYSICAL_PROMPT_LIMITS } from '@/lib/characters/physical-description-limits';
import { PronounsSchema } from './character.types';
import { patchSchemaOf } from './patch-schema';
import { UUIDSchema, TimestampSchema } from './common.types';
import { foldName } from '@/lib/utils/fold-name';

export { DISGUISES_FOLDER };

/** A disguise's name: 1–100 characters, as a character's is. */
export const DISGUISE_NAME_MAX = 100;

/** The most aliases one disguise may carry. */
export const DISGUISE_MAX_ALIASES = 20;

/** The oldest a disguise's fixed age may be. */
export const DISGUISE_AGE_MAX = 100000;

/** The most wardrobe references a disguise's outfit may carry. */
export const DISGUISE_OUTFIT_MAX = 50;

/** The longest one wardrobe reference (an item's id or title) may be. */
export const DISGUISE_OUTFIT_REF_MAX = 200;

/** A folder path relative to `Disguises/` in normal form (`''` = root). */
export const DisguiseFolderPathSchema = z
  .string()
  .max(900)
  .refine(isValidDisguiseFolderPath, {
    message: `Disguise folder must be a clean path of at most ${DISGUISES_FOLDER_MAX_DEPTH} segments, none named "images"`,
  });

/** A folder as a request body carries it: any string, normalised by the writer. */
const DisguiseFolderInputSchema = z.string().max(900);

const DisguiseNameSchema = z.string().trim().min(1).max(DISGUISE_NAME_MAX);
const DisguiseAliasSchema = z.string().trim().min(1).max(DISGUISE_NAME_MAX);

/** The five image-prompt variants, by their file keys. Each optional. */
export const DisguisePhysicalPromptsSchema = z
  .object({
    headAndShoulders: z.string().max(PHYSICAL_PROMPT_LIMITS.headAndShouldersPrompt).nullable().optional(),
    short: z.string().max(PHYSICAL_PROMPT_LIMITS.shortPrompt).nullable().optional(),
    medium: z.string().max(PHYSICAL_PROMPT_LIMITS.mediumPrompt).nullable().optional(),
    long: z.string().max(PHYSICAL_PROMPT_LIMITS.longPrompt).nullable().optional(),
    complete: z.string().max(PHYSICAL_PROMPT_LIMITS.completePrompt).nullable().optional(),
  })
  .strict();
export type DisguisePhysicalPrompts = z.infer<typeof DisguisePhysicalPromptsSchema>;

/** A wardrobe reference: an item's id or its title, resolved in the wearer's pool at put-on. */
const OutfitRefSchema = z.string().trim().min(1).max(DISGUISE_OUTFIT_REF_MAX);

export const DisguiseEntrySchema = z
  .object({
    id: UUIDSchema,
    name: DisguiseNameSchema,
    aliases: z.array(DisguiseAliasSchema).max(DISGUISE_MAX_ALIASES).default([]),
    pronouns: PronounsSchema.nullable().default(null),
    /** A fixed age; null states none. */
    age: z.number().int().min(0).max(DISGUISE_AGE_MAX).nullable().default(null),
    physicalPrompts: DisguisePhysicalPromptsSchema.default({}),
    /** False makes the wearer, to every image pipeline, a thing with no body to draw as one. */
    humanoid: z.boolean().default(true),
    /** Optional wardrobe references that go on with the disguise. */
    outfit: z.array(OutfitRefSchema).max(DISGUISE_OUTFIT_MAX).default([]),
    /** The current portrait among the disguise's own images. */
    imageFileId: UUIDSchema.nullable().default(null),
    /** Free-form data; every other top-level key is reserved. */
    metadata: z.record(z.string(), z.unknown()).default({}),
    archivedAt: TimestampSchema.nullable().default(null),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    /** `## Identity`: what the world knows of them. Third person. */
    identity: z.string().nullable().default(null),
    /** `## Description`: how they come across to someone speaking with them. Third person. */
    description: z.string().nullable().default(null),
    /** `## Physical description`: what the eye sees. Noun phrases. */
    physicalDescription: z.string().nullable().default(null),
    /** `## Notes for the wearer`: how to carry the part. Second person; read by the wearer only. */
    wearerNotes: z.string().nullable().default(null),
    /** Derived from the file's path, never stored. */
    folder: DisguiseFolderPathSchema.default(''),
  })
  .strict();

export type DisguiseEntry = z.infer<typeof DisguiseEntrySchema>;

/** The body sections, in file order: field → heading. */
export const DISGUISE_BODY_SECTIONS = [
  { field: 'identity', heading: 'Identity' },
  { field: 'description', heading: 'Description' },
  { field: 'physicalDescription', heading: 'Physical description' },
  { field: 'wearerNotes', heading: 'Notes for the wearer' },
] as const satisfies ReadonlyArray<{ field: keyof DisguiseEntry; heading: string }>;

export type DisguiseBodyField = (typeof DISGUISE_BODY_SECTIONS)[number]['field'];

/** Every key the frontmatter carries: all of the entry's but the body sections and `folder`. */
export const DISGUISE_FRONTMATTER_KEYS: readonly string[] = Object.keys(DisguiseEntrySchema.shape).filter(
  (key) => key !== 'folder' && !DISGUISE_BODY_SECTIONS.some((s) => s.field === key),
);

/** A parsed file with its folder. `fileStem` is the file's current name (without `.md`), never serialised. */
export type DisguiseRecord = DisguiseEntry & { fileStem?: string };

/** The four tiers, as a Zod enum for request bodies. */
export const DisguiseScopeSchema = z.enum(['character', 'group', 'project', 'general']);
export type DisguiseScope = z.infer<typeof DisguiseScopeSchema>;

/** Where a disguise lives, as a read tags it. */
export interface DisguiseOrigin {
  scope: DisguiseScope;
  /** Owner id; null for General. */
  id: string | null;
  name: string;
}

/** A disguise as a collection read returns it: tagged with its tier. */
export type DisguiseWithOrigin = DisguiseRecord & { origin?: DisguiseOrigin; mountPointId?: string };

/** A reference to a disguise file, as a chat records which one it took. */
export const DisguiseRefSchema = z
  .object({
    mountPointId: UUIDSchema,
    path: z.string().min(1).max(1000),
  })
  .strict();
export type DisguiseRef = z.infer<typeof DisguiseRefSchema>;

/**
 * Normalise an alias list: trimmed, empty dropped, de-duplicated
 * by `foldName` (first spelling kept), and any alias equal to the name
 * dropped. Pure.
 */
export function normalizeDisguiseAliases(name: string, aliases: readonly string[] | null | undefined): string[] {
  const seen = new Set<string>([foldName(name)]);
  const out: string[] = [];
  for (const raw of aliases ?? []) {
    if (typeof raw !== 'string') continue;
    const alias = raw.trim();
    if (!alias) continue;
    const key = foldName(alias);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  return out;
}

// ============================================================================
// SNAPSHOT — what a wearing keeps
// ============================================================================

/**
 * What a wearing keeps of a disguise, taken at put-on (and at Refresh).
 * Everything a reader needs is here, so a wearing survives the file being
 * renamed, edited, archived, moved or deleted.
 */
export const DisguiseSnapshotSchema = z
  .object({
    disguiseId: UUIDSchema,
    name: DisguiseNameSchema,
    aliases: z.array(z.string()).default([]),
    pronouns: PronounsSchema.nullable().default(null),
    age: z.number().int().nullable().default(null),
    identity: z.string().nullable().default(null),
    description: z.string().nullable().default(null),
    physicalDescription: z.string().nullable().default(null),
    physicalPrompts: DisguisePhysicalPromptsSchema.default({}),
    humanoid: z.boolean().default(true),
    wearerNotes: z.string().nullable().default(null),
    outfit: z.array(z.string()).default([]),
    portraitImageId: UUIDSchema.nullable().default(null),
    source: z
      .object({ mountPointId: z.string(), path: z.string(), bodySha256: z.string() })
      .nullable()
      .default(null),
    takenAt: TimestampSchema,
  })
  .strict();
export type DisguiseSnapshot = z.infer<typeof DisguiseSnapshotSchema>;

/**
 * A stored snapshot, read back: the same shape, but a key it does not know is
 * dropped rather than failing the whole snapshot (which would read the seat as
 * undisguised). Writing stays strict ({@link DisguiseSnapshotSchema}).
 */
export const StoredDisguiseSnapshotSchema = DisguiseSnapshotSchema.strip();

// ============================================================================
// REQUEST BODIES
// ============================================================================

/** The editable field set (no identity, timestamps, archive stamp or picture). */
const disguiseFieldsSchema = DisguiseEntrySchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  archivedAt: true,
  imageFileId: true,
  folder: true,
}).extend({
  /** Folder under `Disguises/`; create defaults to the root. */
  folder: DisguiseFolderInputSchema.optional(),
}).strict();

/** `POST …/disguises` body. */
export const createDisguiseSchema = disguiseFieldsSchema;
export type DisguiseCreateBody = z.infer<typeof createDisguiseSchema>;

/** `PUT …/disguises/[disguiseId]` body: any field, nothing defaulted, plus the archive flag and the picture choice. */
export const updateDisguiseSchema = patchSchemaOf(disguiseFieldsSchema).extend({
  archived: z.boolean().optional(),
  imageFileId: UUIDSchema.nullable().optional(),
}).strict();
export type DisguiseUpdateBody = z.infer<typeof updateDisguiseSchema>;

/** `POST …/disguises?action=duplicate` body. */
export const duplicateDisguiseSchema = z.object({
  disguiseId: z.string().min(1, 'disguiseId is required'),
}).strict();

/** `POST …/disguises?action=copy-from-character` body. */
export const copyDisguiseFromCharacterSchema = z.object({
  characterId: UUIDSchema,
  /** The new disguise's name; defaults to the character's. */
  name: DisguiseNameSchema.optional(),
  folder: DisguiseFolderInputSchema.optional(),
}).strict();

/** `POST …/disguises?action=create-folder` / `delete-folder` body. */
export const disguiseFolderPathBodySchema = z.object({
  path: DisguiseFolderInputSchema.min(1, 'A folder path is required'),
}).strict();

/** `POST …/disguises?action=rename-folder` body. */
export const renameDisguiseFolderSchema = z.object({
  path: DisguiseFolderInputSchema.min(1, 'A folder path is required'),
  name: z.string().min(1, 'A folder name is required').max(200),
}).strict();

/** `POST …/disguises?action=move-items` / `copy-items` body. */
export const fileDisguisesSchema = z.object({
  disguiseIds: z.array(z.string().min(1)).min(1, 'At least one disguise is required').max(500),
  folder: DisguiseFolderInputSchema,
}).strict();

/** `POST /api/v1/disguises?action=move-to-tier|copy-to-tier` body. */
export const disguiseTransferSchema = z.object({
  action: z.enum(['move', 'copy']),
  disguiseId: UUIDSchema,
  from: z.object({ scope: DisguiseScopeSchema, id: z.string().nullable().optional() }).strict(),
  to: z.object({ scope: DisguiseScopeSchema, id: z.string().nullable().optional() }).strict(),
}).strict();

/** `GET /api/v1/characters/[id]/disguises?action=reach` query: the wearer's pool. */
export const disguiseReachQuerySchema = z
  .object({
    projectId: UUIDSchema.optional(),
    chatId: UUIDSchema.optional(),
  })
  .strict();

// ============================================================================
// ARRIVALS
// ============================================================================

/**
 * How a seat arrives: as themself, in a chosen disguise, or in the disguise
 * the source chat (a continuation's or a merge's) has them in now. Beside
 * `OutfitSelectionSchema`; sent by New Chat, Add Character and Merge From.
 */
export const DisguiseSelectionSchema = z
  .object({
    characterId: UUIDSchema,
    mode: z.enum(['none', 'chosen', 'previous_chat']),
    /** The disguise file, for `chosen`. */
    disguise: DisguiseRefSchema.optional(),
    /** "The company knows who it is" (off by default). */
    inOnIt: z.enum(['nobody', 'everyone']).optional(),
  })
  .strict();
export type DisguiseSelection = z.infer<typeof DisguiseSelectionSchema>;
export type DisguiseSelectionMode = DisguiseSelection['mode'];
