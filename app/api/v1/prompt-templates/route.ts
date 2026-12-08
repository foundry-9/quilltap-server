/**
 * Prompt Templates API v1 - Collection Endpoint
 *
 * GET /api/v1/prompt-templates - List all templates (built-in + user's)
 * POST /api/v1/prompt-templates - Create a new user template
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { createTemplateSchema } from '@/lib/api/contract/schemas/prompt-templates';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req: NextRequest, { user, repos }) => {
  const templates = await repos.promptTemplates.findAllForUser(user.id);
  return NextResponse.json({
    templates,
    count: templates.length,
  });
});

// ============================================================================
// POST Handler
// ============================================================================

export const POST = createContextHandler(async (req: NextRequest, { user, repos }) => {
  const body = await req.json();
  const validatedData = createTemplateSchema.parse(body);
  const template = await repos.promptTemplates.create({
    userId: user.id,
    name: validatedData.name,
    content: validatedData.content,
    description: validatedData.description || null,
    isBuiltIn: false,
    category: validatedData.category || null,
    modelHint: validatedData.modelHint || null,
    tags: [],
  });

  logger.info('[Prompt Templates v1] Template created', {
    templateId: template.id,
    userId: user.id,
    name: validatedData.name,
  });

  return NextResponse.json({ template }, { status: 201 });
});
