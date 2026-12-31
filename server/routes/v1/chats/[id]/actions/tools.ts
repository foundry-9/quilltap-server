/**
 * Chats API v1 - Tool Actions
 *
 * Handles add-tool-result and update-tool-settings actions
 */

import { guardLinkStore } from '@/lib/files/link-store-guard';
import { randomUUID } from 'node:crypto';
import { logger } from '@/lib/logger';
import { successResponse } from '@/lib/api/responses';
import { toolResultSchema, updateToolSettingsSchema, keepGeneratedImagesSchema } from '@/lib/api/contract/schemas/chats';
import type { RequestContext } from '@/lib/api/middleware';
import type { z } from 'zod';
import { badRequest, notFound, type ApiResponse } from '@/lib/api/responses';
import { resolveStoredFile } from '@/lib/files/stored-file-ref';
import { findStoredFilesByLinkIds } from '@/lib/files/stored-file-records';
import { getInheritedTags } from '@/lib/files/tag-inheritance';
import { postLanternImageNotification, readLanternImageAlert } from '@/lib/services/lantern-notifications/writer';

type ToolResultInput = z.infer<typeof toolResultSchema>;

/**
 * Enter a tool result in the transcript. A user-initiated one renders as a
 * Prospero-authored standalone bubble; a character-initiated one stays with
 * the ASSISTANT message before it and carries no Staff sender.
 */
async function addToolResultMessage(
  chatId: string,
  validated: ToolResultInput,
  { user, repos }: RequestContext,
) {
  const isUserInitiated = validated.initiatedBy === 'user';
  const operatorName = isUserInitiated ? (user.name || user.username) : undefined;

  return repos.chats.addMessage(chatId, {
    type: 'message',
    id: randomUUID(),
    role: 'TOOL',
    systemSender: isUserInitiated ? 'prospero' : null,
    systemKind: isUserInitiated ? 'tool-run' : null,
    content: JSON.stringify({
      tool: validated.tool,
      toolName: validated.tool,
      initiatedBy: validated.initiatedBy,
      operatorName,
      prompt: validated.prompt,
      result: validated.result,
      images: validated.images,
      success: validated.initiatedBy === 'user' ? true : validated.result?.success ?? false,
    }),
    createdAt: new Date().toISOString(),
    attachments: [],
  });
}

/**
 * Add a tool result message to the chat
 */
export async function handleAddToolResult(
  req: Request,
  chatId: string,
  ctx: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const validated = toolResultSchema.parse(body);

  const toolResultMessage = await addToolResultMessage(chatId, validated, ctx);

  logger.info('[Chats v1] Tool result added', { chatId, tool: validated.tool });

  return Response.json({
    success: true,
    message: toolResultMessage,
  });
}

/**
 * Keep pictures from the Generate Image dialog (#593). The dialog makes them
 * unfiled (`fileForChat: false`); the ones the user ticks are filed for the
 * chat here — the chat as a subject of each picture's link, the chat's tags
 * on its meta, the Lantern's notice — and entered in the transcript as the
 * user's `generate_image` result, which the Salon then attaches to the next
 * message. A picture not kept is never touched: it stays with the home page
 * generator's pictures.
 */
export async function handleKeepGeneratedImages(
  req: Request,
  chatId: string,
  ctx: RequestContext
): Promise<ApiResponse> {
  const { repos } = ctx;
  const validated = keepGeneratedImagesSchema.parse(await req.json());

  // Every id must be a stored picture: resolve each to its link and meta.
  const linkIds: string[] = [];
  for (const image of validated.images) {
    const linkId = (await resolveStoredFile(image.id, repos))?.linkId ?? null;
    if (!linkId) {
      logger.debug('[Chats v1] keep-generated-images: no stored file for id', { chatId, id: image.id });
      return badRequest(`No stored picture with id ${image.id}`);
    }
    linkIds.push(linkId);
  }
  const records = await findStoredFilesByLinkIds(linkIds, repos);
  const notPictures = linkIds.filter(linkId => records.find(r => r.linkId === linkId)?.meta?.category !== 'IMAGE');
  if (notPictures.length > 0) {
    logger.debug('[Chats v1] keep-generated-images: not pictures', { chatId, notPictures });
    return badRequest('Only stored pictures can be kept');
  }

  // Every store is asked before the first picture is filed.
  for (const linkId of linkIds) await guardLinkStore(linkId, 'chats.keepGeneratedImages');

  const chatTags = await getInheritedTags([chatId]);
  // The image-alert setting, read once before the loop writes: every notice
  // answers to the same setting, and no `chats` read follows a notice the
  // loop has already posted (#697).
  const chat = await repos.chats.findById(chatId);
  const alertEnabled = chat ? await readLanternImageAlert(chat) : false;
  logger.debug('[Chats v1] keep-generated-images: image alert read ahead of the notices', {
    chatId,
    chatFound: !!chat,
    alertEnabled,
  });
  for (const linkId of linkIds) {
    await repos.docMountLinkMeta.addSubjects(linkId, [chatId]);
    for (const tagId of chatTags) {
      await repos.docMountLinkMeta.addTag(linkId, tagId);
    }
    await postLanternImageNotification({
      chatId,
      linkId,
      kind: { kind: 'character-image', requesterName: 'the storyteller' },
      alertEnabled,
    });
  }
  logger.debug('[Chats v1] keep-generated-images: filed for the chat', {
    chatId,
    linkIds,
    tagCount: chatTags.length,
  });

  const message = await addToolResultMessage(chatId, {
    tool: 'generate_image',
    initiatedBy: 'user',
    prompt: validated.prompt,
    images: validated.images.map((image, index) => ({ id: linkIds[index], filename: image.filename })),
  }, ctx);

  logger.info('[Chats v1] Generated pictures kept', { chatId, count: linkIds.length });

  return Response.json({
    success: true,
    message,
    images: linkIds,
  });
}

/**
 * Update tool settings for a chat
 */
export async function handleUpdateToolSettings(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const validated = updateToolSettingsSchema.parse(body);

  // Update the chat with new tool settings
  // Set forceToolsOnNextMessage flag to trigger tool change notification on next message
  const updatedChat = await repos.chats.update(chatId, {
    disabledTools: validated.disabledTools,
    disabledToolGroups: validated.disabledToolGroups,
    forceToolsOnNextMessage: true,
  });
  if (!updatedChat) return notFound('Chat');

  logger.info('[Chats v1] Tool settings updated', {
    chatId,
    disabledToolsCount: validated.disabledTools.length,
    disabledTools: validated.disabledTools,
    disabledGroupsCount: validated.disabledToolGroups.length,
    disabledToolGroups: validated.disabledToolGroups,
  });

  return successResponse({
    disabledTools: validated.disabledTools,
    disabledToolGroups: validated.disabledToolGroups,
  });
}
