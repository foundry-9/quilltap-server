/**
 * Request schemas for the `/api/v1/system` routes. The routes parse with the
 * body and query constants here and the registry (`../resources/system.ts`)
 * declares them, so the two never disagree; the `…Query` objects marked as
 * descriptions say what a handler reads one by one and parse nothing. Data
 * layer: imports only `zod`.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// /api/v1/system/backup
// ---------------------------------------------------------------------------

/**
 * `?action=snapshot` body: which databases to copy. It names no path: the
 * server chooses where it writes. The names are `SNAPSHOT_DATABASES`
 * (`lib/database/backends/sqlite/snapshot.ts`), and `tsc` holds the two equal.
 */
export const SnapshotSchema = z.object({
  databases: z.array(z.enum(['main', 'llm-logs', 'mount-index'])).min(1, 'Name at least one database').max(3),
});

// ---------------------------------------------------------------------------
// /api/v1/system/restore
// ---------------------------------------------------------------------------

/** `?action=preview` body. */
export const RestorePreviewSchema = z.object({
  uploadId: z.string({ error: 'uploadId is required' }).min(1, 'uploadId is required'),
});

/** Restore body. */
export const RestoreSchema = RestorePreviewSchema.extend({
  mode: z.enum(['replace', 'new-account'], { error: 'mode must be "replace" or "new-account"' }),
  keepArchivedCharacterBundles: z.boolean().default(true),
  /** Replace although the backup says it could not read part of what this deletes (else a 409, `BACKUP_INCOMPLETE`). */
  acceptMissingData: z.boolean().default(false),
});

// ---------------------------------------------------------------------------
// /api/v1/system/dynamic-backgrounds
// ---------------------------------------------------------------------------

export const ScopeQuery = z
  .object({
    scope: z.enum(['home', 'project', 'character']),
    id: z.string().uuid().optional(),
    orientation: z.enum(['landscape', 'portrait']).default('landscape'),
  })
  .strict()
  .refine((q) => (q.scope === 'home' ? q.id === undefined : q.id !== undefined), {
    message: '`id` is required for project and character, and refused for home',
    path: ['id'],
  });

export const ImageQuery = z
  .object({
    scope: z.enum(['home', 'project', 'character']),
    id: z.string().uuid().optional(),
    orientation: z.enum(['landscape', 'portrait']).default('landscape'),
    seed: z.string().regex(/^[0-9a-f]{1,64}$/i),
  })
  .strict()
  .refine((q) => (q.scope === 'home' ? q.id === undefined : q.id !== undefined), {
    message: '`id` is required for project and character, and refused for home',
    path: ['id'],
  });

// ---------------------------------------------------------------------------
// Descriptions of what handlers read one by one (the routes do not parse with these)
// ---------------------------------------------------------------------------

/** Describes what `GET /api/v1/system/agent-runs` reads; the handler does not parse with it. */
export const listAgentRunsQuery = z.object({
  scope: z.string().optional(),
});

/** Describes what `GET /api/v1/system/directories` reads; the handler does not parse with it. */
export const listDirectoriesQuery = z.object({
  path: z.string().optional(),
});

/** Describes what `GET /api/v1/system/jobs` reads; the handler does not parse with it. */
export const jobStatsQuery = z.object({
  includeJobs: z.string().optional(),
  includeByType: z.string().optional(),
  chatId: z.string().optional(),
});

/** Describes what the image-aesthetics routes read (in `lib/image-gen/aesthetic.ts`); the handlers do not parse with it. */
export const imageAestheticQuery = z.object({
  kind: z.string().optional(),
});

/** Describes what `GET /api/v1/system/tools?action=export-entities` reads (in `lib/system-tools/export.ts`); the handler does not parse with it. */
export const exportEntitiesQuery = z.object({
  type: z.string().optional(),
});

/** Describes what `GET /api/v1/system/tools?action=export-preview` reads (in `lib/system-tools/export.ts`); the handler does not parse with it. */
export const exportPreviewQuery = z.object({
  type: z.string().optional(),
  scope: z.string().optional(),
  selectedIds: z.string().optional(),
  includeMemories: z.string().optional(),
});

/** Describes what `GET /api/v1/system/tools?action=capabilities-report-progress` reads (in `lib/system-tools/almanack-reports.ts`); the handler does not parse with it. */
export const capabilitiesReportProgressQuery = z.object({
  id: z.string().optional(),
});

/** Describes what `GET /api/v1/system/tools?action=capabilities-report-get` reads (in `lib/system-tools/almanack-reports.ts`); the handler does not parse with it. */
export const capabilitiesReportGetQuery = z.object({
  reportId: z.string().optional(),
  download: z.string().optional(),
});
