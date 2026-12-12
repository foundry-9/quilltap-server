/**
 * Request schemas for the `/api/v1/themes` routes. The routes parse with these
 * objects and the registry (`../resources/themes.ts`) declares them, so the two
 * never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';

const requiredString = (field: string) =>
  z.string({ error: `Missing or invalid "${field}" field` }).min(1, `Missing or invalid "${field}" field`);

const urlString = requiredString('url').refine((value) => URL.canParse(value), 'Invalid URL format');

export const installFromUrlSchema = z.object({ url: urlString });
export const addSourceSchema = z.object({
  url: urlString,
  name: z.string().optional(),
  publicKey: z.string().optional(),
});
export const removeSourceSchema = z.object({ name: requiredString('name') });
export const installRegistrySchema = z.object({
  themeId: requiredString('themeId'),
  registryUrl: requiredString('registryUrl'),
});

/** Describes what `GET /api/v1/themes?action=registry` reads; the handler does not parse with it. */
export const registryQuery = z.object({
  q: z.string().optional(),
});
