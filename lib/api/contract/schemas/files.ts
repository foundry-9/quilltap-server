/**
 * Query descriptions for the `/api/v1/files` routes. The routes read their
 * parameters one by one and do not parse with these; the registry
 * (`../resources/files.ts`) declares them so clients can learn the names.
 * Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/files` reads; the handler does not parse with it. */
export const listFilesQuery = z.object({
  projectId: z.string().optional(),
  folderPath: z.string().optional(),
  filter: z.string().optional(),
  /** A link meta category, or `ARCHIVE` (archive bundles only), or `BACKUP` (accepted; lists nothing). */
  category: z.string().optional(),
});

/** `GET /api/v1/files?action=find-by-sha256`: a SHA-256 as 64 hex digits, either case (#659). */
export const findBySha256Query = z.object({
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/, 'sha256 must be 64 hex digits'),
});

/** Describes what `GET /api/v1/files/[id]` reads; the handler does not parse with it. */
export const downloadFileQuery = z.object({
  download: z.string().optional(),
});

/** Describes what `GET /api/v1/files/[id]?action=thumbnail` reads; the handler does not parse with it. */
export const thumbnailQuery = z.object({
  size: z.string().optional(),
});

/** Describes what `DELETE /api/v1/files/[id]` reads; the handler does not parse with it. */
export const deleteFileQuery = z.object({
  force: z.string().optional(),
  dissociate: z.string().optional(),
});

/**
 * The query of every other stored-file delete (`deleteStoredFile`, refactor
 * 4.17 file identity §5.8): `dissociate=true` takes the file out of what uses
 * it (portraits, overrides, attachments) first; without it a file in use is a
 * 400 with `FILE_HAS_ASSOCIATIONS`.
 */
export const deleteStoredFileQuery = z.object({
  dissociate: z.string().optional(),
});

/** The body of `POST /api/v1/files?action=relink-from-backup`; the handler parses with it. */
export const relinkFromBackupBody = z.object({
  /** A main-database backup's file name in the backups folder (`quilltap-YYYY-MM-DDTHHmmss.db`). */
  backup: z.string().min(1),
  /** Plan and report; write nothing. Defaults to true, so a bare call changes nothing. */
  dryRun: z.boolean().default(true),
});
