/**
 * Request schemas for the `/api/v1/theme-drafts` routes (Calliope Live). The
 * routes parse with these objects and the registry
 * (`../resources/theme-drafts.ts`) declares them, so the two never disagree.
 * The field building blocks are exported because the drafts route's multipart
 * form schemas use them too. Data layer: imports only `zod`.
 */
import { z } from 'zod';

// ============================================================================
// /api/v1/theme-drafts
// ============================================================================

export const CreateDraftSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    from: z.string().min(1).max(64).optional(),
  })
  .strict();

// ============================================================================
// /api/v1/theme-drafts/[id]: manifest and file operations
// ============================================================================

export const manifestRevision = z.string().min(1);
export const fontStyle = z.enum(['normal', 'italic', 'oblique']);
export const fontDisplay = z.enum(['auto', 'block', 'swap', 'fallback', 'optional']);
const fontWeight = z.string().trim().min(1).max(20);
export const licence = z.string().trim().min(1).max(200);
const bundlePath = z.string().trim().min(1).max(300);

export const UpdateFontSchema = z.strictObject({
  manifestRevision,
  index: z.number().int().min(0),
  fields: z.strictObject({
    family: z.string().trim().min(1).max(100).optional(),
    weight: fontWeight.nullable().optional(),
    style: fontStyle.nullable().optional(),
    display: fontDisplay.nullable().optional(),
    license: licence.optional(),
    licenseFile: bundlePath.nullable().optional(),
  }),
});
export const RemoveFontSchema = z.strictObject({ manifestRevision, index: z.number().int().min(0) });
export const RemoveFileSchema = z.strictObject({ manifestRevision, path: bundlePath });
export const ClearIconSchema = z.strictObject({ manifestRevision, name: z.string().trim().min(1).max(60) });
export const SetSubsystemSchema = z.strictObject({
  manifestRevision,
  subsystem: z.string().trim().min(1).max(60),
  fields: z.strictObject({
    name: z.string().max(100).optional(),
    description: z.string().max(500).optional(),
    thumbnail: z.string().max(300).optional(),
    backgroundImage: z.string().max(300).optional(),
  }),
});
const AuthorSchema = z.union([
  z.string().trim().min(1).max(200),
  z.strictObject({ name: z.string().trim().min(1).max(200), email: z.string().max(200).optional(), url: z.string().max(500).optional() }),
]);
export const SetManifestSchema = z.strictObject({
  manifestRevision,
  fields: z.strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().max(500).nullable().optional(),
    author: AuthorSchema.optional(),
    license: licence.nullable().optional(),
    tags: z.array(z.string().max(40)).max(20).optional(),
    supportsDarkMode: z.boolean().optional(),
    previewImage: bundlePath.nullable().optional(),
  }),
});

export const SetStylesFileSchema = z.strictObject({ manifestRevision });
export const ClearStylesFileSchema = z.strictObject({ manifestRevision, deleteFile: z.boolean().optional() });

/**
 * Describes what `GET /api/v1/theme-drafts/[id]?action=export` reads besides
 * `action`; the handler parses the whole query with its own
 * `ExportQuerySchema`, which names `action` too and so cannot be the registry's.
 */
export const exportDraftQuery = z.object({
  form: z.string().optional(),
});
