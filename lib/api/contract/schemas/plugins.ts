/**
 * Request schemas for the `/api/v1/plugins` routes. The routes parse with
 * these objects and the registry (`../resources/plugins.ts`) declares them, so
 * the two never disagree; the `…Query` object says what a handler reads and
 * parses nothing. Data layer: imports only `zod`.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// /api/v1/plugins
// ---------------------------------------------------------------------------

export const searchPluginsSchema = z.object({
  query: z.string().min(1, 'Search query is required'),
  type: z.enum(['provider', 'theme', 'tool', 'all']).prefault('all'),
});

export const installPluginSchema = z.object({
  packageName: z.string().min(1, 'Package name is required'),
  version: z.string().optional(),
});

export const uninstallPluginSchema = z.object({
  packageName: z.string().min(1, 'Package name is required'),
});

/** Describes what `GET /api/v1/plugins` reads; the handler does not parse with it. */
export const listPluginsQuery = z.object({
  filter: z.string().optional(),
});

// ---------------------------------------------------------------------------
// /api/v1/plugins/[name]
// ---------------------------------------------------------------------------

export const setConfigSchema = z.object({
  config: z.record(z.string(), z.unknown()),
});

/** PUT body: switch the plugin on or off. */
export const SetEnabledSchema = z.object({
  enabled: z.boolean({ error: 'Missing required field: enabled' }),
});
