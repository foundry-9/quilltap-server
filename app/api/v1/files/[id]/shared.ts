import { logger } from '@/lib/logger';

export { buildContentDisposition } from '@/lib/api/content-disposition';

/**
 * Remove a file from every attachment list and avatar field that names it,
 * under either id a reference may hold: the row's own id, or (from 4.17) the
 * link id the row records.
 */
export async function dissociateFileFromAll(fileId: string, file: any, repos: any): Promise<void> {
  const timestamp = new Date().toISOString();
  const filename = file.originalFilename || 'unknown file';
  const refIds: string[] = Array.from(new Set([fileId, file.mountLinkId].filter((id): id is string => !!id)));
  logger.debug('[Files v1] Dissociating file', { fileId, refIds });

  const chats = await repos.chats.findAll();
  for (const entityId of file.linkedTo) {
    for (const chat of chats) {
      try {
        const messages = await repos.chats.getMessages(chat.id);
        const message = messages.find((entry: any) => entry.id === entityId && entry.type === 'message');
        if (
          message &&
          message.type === 'message' &&
          'attachments' in message &&
          message.attachments?.some((attachmentId: string) => refIds.includes(attachmentId))
        ) {
          const note = `\n\n[Attachment "${filename}" deleted ${timestamp}]`;
          await repos.chats.updateMessage(chat.id, message.id, {
            content: message.content + note,
            attachments: message.attachments.filter((attachmentId: string) => !refIds.includes(attachmentId)),
          });
          break;
        }
      } catch (error) {
        logger.warn('[Files v1] Error updating message during dissociation', {
          chatId: chat.id,
          fileId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  try {
    for (const refId of refIds) {
      const charsWithDefault = await repos.characters.findByDefaultImageId(refId);
      for (const character of charsWithDefault) {
        await repos.characters.update(character.id, { defaultImageId: null });
      }
    }
  } catch (error) {
    logger.warn('[Files v1] Error clearing character defaultImageId', {
      fileId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    for (const refId of refIds) {
      const charsWithOverride = await repos.characters.findByAvatarOverrideImageId(refId);
      for (const character of charsWithOverride) {
        const filteredOverrides = character.avatarOverrides.filter(
          (override: any) => !refIds.includes(override.imageId)
        );
        await repos.characters.update(character.id, { avatarOverrides: filteredOverrides });
      }
    }
  } catch (error) {
    logger.warn('[Files v1] Error clearing character avatarOverrides', {
      fileId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    await repos.files.update(fileId, { linkedTo: [] });
  } catch (error) {
    logger.warn('[Files v1] Error clearing file linkedTo', {
      fileId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  logger.info('[Files v1] File dissociation complete', {
    fileId,
    filename,
  });
}