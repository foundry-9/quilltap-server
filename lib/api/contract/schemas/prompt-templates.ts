/**
 * Request schemas for the `/api/v1/prompt-templates` routes. The routes parse
 * with these objects and the registry (`../resources/prompt-templates.ts`)
 * declares them, so the two never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';

export const createTemplateSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  content: z.string().min(1, 'Content is required'),
  description: z.string().max(500).optional(),
  category: z.string().optional(),
  modelHint: z.string().optional(),
});

export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;

export const updateTemplateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  content: z.string().min(1).optional(),
  description: z.string().max(500).optional(),
  category: z.string().optional(),
  modelHint: z.string().optional(),
});

export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;
