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
  category: z.string().optional(),
});

/** Describes what `GET /api/v1/files/[id]` and `GET /api/v1/files/proxy/[...key]` read; the handlers do not parse with it. */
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

/** The body of `POST /api/v1/files?action=relink-from-backup`; the handler parses with it. */
export const relinkFromBackupBody = z.object({
  /** A main-database backup's file name in the backups folder (`quilltap-YYYY-MM-DDTHHmmss.db`). */
  backup: z.string().min(1),
  /** Plan and report; write nothing. Defaults to true, so a bare call changes nothing. */
  dryRun: z.boolean().default(true),
});
