/**
 * Chats API v1 - Tag Actions
 *
 * Handles add-tag and remove-tag actions
 */

import { logger } from '@/lib/logger';
import { notFound, type ApiResponse } from '@/lib/api/responses';
import { addTagSchema, removeTagSchema } from '@/lib/api/contract/schemas/chats';
import type { RequestContext } from '@/lib/api/middleware';

/**
 * Add a tag to a chat
 */
export async function handleAddTag(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const validatedData = addTagSchema.parse(body);

  const tag = await repos.tags.findById(validatedData.tagId);
  if (!tag) {
    return notFound('Tag');
  }

  if (!(await repos.chats.addTag(chatId, validatedData.tagId))) return notFound('Chat');

  logger.info('[Chats v1] Tag added', { chatId, tagId: validatedData.tagId });

  return Response.json({ success: true, tag }, { status: 201 });
}

/**
 * Remove a tag from a chat
 */
export async function handleRemoveTag(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const validatedData = removeTagSchema.parse(body);

  if (!(await repos.chats.removeTag(chatId, validatedData.tagId))) return notFound('Chat');

  logger.info('[Chats v1] Tag removed', { chatId, tagId: validatedData.tagId });

  return Response.json({ success: true });
}
