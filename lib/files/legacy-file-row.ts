/**
 * The shape of a retired `files` row, read only from what an older release
 * left behind.
 *
 * Refactor 4.17 Phase 11 dropped the `files` table (`drop-files-table-v1`): a
 * stored file's record is its document-store link, the link's meta and its
 * subjects, and an archived character's bundle is described by its sidecar
 * (`lib/characters/archive-bundles.ts`). What a row looked like is still
 * read, permanently (spec §8 item 10), in three places:
 *
 * - restore, from a backup made before 4.19 (`data/files.json`), which it
 *   folds into links, meta and aliases (`foldLegacyFileRows`) and writes no
 *   row for;
 * - the start-up filing of loose pre-4.17 files (`settleLegacyFileReferences`),
 *   for an instance upgraded straight from before 4.17 whose table has not
 *   been dropped yet (the rows are read by `migrations/lib/legacy-file-rows.ts`);
 * - the migrations that read the table before it is dropped.
 *
 * Nothing writes this shape. `.qtap` imports read their own `file` record
 * (`ExportedFile`), which is the same fields.
 *
 * Client-safe (Zod only).
 *
 * @module files/legacy-file-row
 */

import { z } from 'zod';
import { UUIDSchema, TimestampSchema } from '@/lib/schemas/common.types';
import {
  FileCategoryEnum,
  FileSourceEnum,
  GenerationModerationEnum,
} from '@/lib/schemas/mount-index.types';

/** A loose file's sync state, as the retired `files` watcher recorded it. */
export const LegacyFileStatusEnum = z.enum(['ok', 'orphaned']);
export type LegacyFileStatus = z.infer<typeof LegacyFileStatusEnum>;

/** A retired `files` row, as the table and `data/files.json` held it. */
export const LegacyFileRowSchema = z.object({
  id: UUIDSchema,
  sha256: z.string().length(64),
  originalFilename: z.string(),
  mimeType: z.string(),
  size: z.number(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  isPlainText: z.boolean().optional(),
  linkedTo: z.array(UUIDSchema).default([]),
  source: FileSourceEnum,
  category: FileCategoryEnum,
  generationPrompt: z.string().nullable().optional(),
  generationModel: z.string().nullable().optional(),
  generationRevisedPrompt: z.string().nullable().optional(),
  generationKey: z.string().nullable().optional(),
  generationModeration: GenerationModerationEnum.nullable().optional(),
  description: z.string().nullable().optional(),
  tags: z.array(UUIDSchema).default([]),
  projectId: UUIDSchema.nullable().optional(),
  folderPath: z.string().nullable().optional(),
  storageKey: z.string().nullable().optional(),
  mountLinkId: UUIDSchema.nullable().optional(),
  fileStatus: LegacyFileStatusEnum.default('ok').optional(),
  // Set by refactor 4.17 Phase 11 on the live table only (never in a backup):
  // when the row's caption, project and re-filed folder were moved onto its
  // link, so no later pass moves them again.
  factsMovedAt: z.string().nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type LegacyFileRow = z.infer<typeof LegacyFileRowSchema>;

const MOUNT_BLOB_PREFIX = 'mount-blob:';

/**
 * True when a retired row's `storageKey` named a blob in a document store
 * (`mount-blob:<mountPointId>:<blobId>`), as every row written since the
 * store cutover did; false for a key under `files/` (a "disk-keyed" row).
 */
export function isLegacyMountBlobKey(storageKey: string | null | undefined): boolean {
  return typeof storageKey === 'string' && storageKey.startsWith(MOUNT_BLOB_PREFIX);
}

/** The store and blob a retired row's `mount-blob:` key names, or null. */
export function parseLegacyMountBlobKey(
  storageKey: string | null | undefined,
): { mountPointId: string; blobId: string } | null {
  if (!isLegacyMountBlobKey(storageKey)) return null;
  const rest = (storageKey as string).slice(MOUNT_BLOB_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep < 1 || sep === rest.length - 1) return null;
  return { mountPointId: rest.slice(0, sep), blobId: rest.slice(sep + 1) };
}

/** A `mount-blob:` key for a store and blob: only to rewrite a restored row's key. */
export function legacyMountBlobKey(mountPointId: string, blobId: string): string {
  return `${MOUNT_BLOB_PREFIX}${mountPointId}:${blobId}`;
}
