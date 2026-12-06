/**
 * Disguise snapshot — what a wearing keeps of a disguise, taken at put-on
 * (and again at Refresh). Everything a reader needs is in the snapshot, so a
 * wearing survives the file being renamed, edited, archived, moved or
 * deleted, and a running chat does not follow edits to the file until the
 * operator refreshes it.
 *
 * Client-safe: pure.
 *
 * @module lib/disguises/snapshot
 */

import {
  DisguiseSnapshotSchema,
  type DisguiseRecord,
  type DisguiseSnapshot,
} from '@/lib/schemas/disguise.types';

/** The file a snapshot was taken from (`lookupDisguiseRef` answers all three). */
export interface DisguiseSnapshotSource {
  mountPointId: string;
  path: string;
  bodySha256: string;
}

/**
 * Snapshot a disguise. `portraitImageId` is the disguise's current portrait
 * (`imageFileId`); `source` is the file it was read from, or null when it came
 * from nowhere a refresh could re-read. Validated against
 * {@link DisguiseSnapshotSchema}, so a snapshot that would not load back is
 * never made.
 */
export function snapshotDisguise(
  record: DisguiseRecord,
  source: DisguiseSnapshotSource | null,
  now: Date = new Date(),
): DisguiseSnapshot {
  return DisguiseSnapshotSchema.parse({
    disguiseId: record.id,
    name: record.name,
    aliases: [...(record.aliases ?? [])],
    pronouns: record.pronouns ? { ...record.pronouns } : null,
    age: record.age ?? null,
    identity: record.identity ?? null,
    description: record.description ?? null,
    physicalDescription: record.physicalDescription ?? null,
    physicalPrompts: { ...(record.physicalPrompts ?? {}) },
    humanoid: record.humanoid !== false,
    wearerNotes: record.wearerNotes ?? null,
    outfit: [...(record.outfit ?? [])],
    portraitImageId: record.imageFileId ?? null,
    source: source ? { mountPointId: source.mountPointId, path: source.path, bodySha256: source.bodySha256 } : null,
    takenAt: now.toISOString(),
  });
}
