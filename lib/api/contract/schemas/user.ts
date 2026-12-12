/**
 * Request schemas for the `/api/v1/user` routes. The routes parse with these
 * objects and the registry (`../resources/user.ts`) declares them, so the two
 * never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';

export const updateProfileSchema = z.object({
  // null clears the field: neither is required in a single-user instance.
  name: z.string().min(1).max(200).nullable().optional(),
  email: z.email().nullable().optional(),
  image: z.url().optional().or(z.literal('')),
});

export const avatarSchema = z.object({
  imageId: z.string().nullable(),
});

export const themePreferenceUpdateSchema = z.object({
  activeThemeId: z.string().nullable().optional(),
  colorMode: z.enum(['light', 'dark', 'system']).optional(),
  customOverrides: z.record(z.string(), z.string()).optional(),
});
