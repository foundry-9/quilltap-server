/**
 * Request schemas for the `/api/v1/terminals` routes. The routes parse with
 * these objects and the registry (`../resources/terminals.ts`) declares them,
 * so the two never disagree. The `…Query` objects describe what a handler reads
 * one parameter at a time; the handlers do not parse with them. Data layer:
 * imports only `zod`.
 */
import { z } from 'zod';

// ============================================================================
// /api/v1/terminals
// ============================================================================

export const spawnTerminalSchema = z.object({
  chatId: z.string().uuid(),
  label: z.string().nullable().optional(),
  shell: z.string().optional(),
  cwd: z.string().optional(),
  cols: z.number().int().positive().optional(),
  rows: z.number().int().positive().optional(),
});

/** Describes what `GET /api/v1/terminals` reads; the handler does not parse with it. */
export const listTerminalsQuery = z.object({
  chatId: z.string().optional(),
});

// ============================================================================
// /api/v1/terminals/[id]
// ============================================================================

export const signalSchema = z.object({
  signal: z.enum(['SIGINT', 'SIGTERM', 'SIGHUP']),
});

export const writeSchema = z.object({
  data: z.string(),
});
