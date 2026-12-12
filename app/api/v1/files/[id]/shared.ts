import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';

export { buildContentDisposition } from '@/lib/api/content-disposition';

/**
 * Remove a file from every attachment list and avatar field that names it,
 * under any id a reference may hold: the row's own id, the link id the row
 * records, or the link it was found to have (`linkId`). The messages are found
 * through the link's subjects (`doc_mount_link_subjects`, what `files.linkedTo`
 * held; refactor 4.17 spec §5.8 step 2), and the link's subjects are removed
 * afterwards beside the row's `linkedTo`. A row no link holds (`linkId` null)
 * has only its own `linkedTo` to walk.
 */
export async function dissociateFileFromAll(fileId: string, file: any, repos: any, linkId: string | null): Promise<void> {
  const timestamp = new Date().toISOString();
  const filename = file.originalFilename || 'unknown file';
  const refIds: string[] = Array.from(new Set([fileId, file.mountLinkId, linkId].filter((id): id is string => !!id)));
  const subjects: string[] = linkId
    ? ((await repos.docMountLinkMeta.findSubjectsByLinkIds([linkId])) as Map<string, string[]>).get(linkId) ?? []
    : (file.linkedTo ?? []);
  logger.debug('[Files v1] Dissociating file', { fileId, linkId, refIds, subjectCount: subjects.length, subjectsFrom: linkId ? 'link' : 'row' });

  const chats = await repos.chats.findAll();
  for (const entityId of subjects) {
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
          error: getErrorMessage(error),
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
      error: getErrorMessage(error),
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
      error: getErrorMessage(error),
    });
  }

  if (linkId) {
    try {
      const removed = await repos.docMountFileLinks.removeSubjects(linkId);
      logger.debug('[Files v1] Removed the link subjects', { fileId, linkId, removed });
    } catch (error) {
      logger.warn('[Files v1] Error removing link subjects', {
        fileId,
        linkId,
        error: getErrorMessage(error),
      });
    }
  }

  try {
    await repos.files.update(fileId, { linkedTo: [] });
  } catch (error) {
    logger.warn('[Files v1] Error clearing file linkedTo', {
      fileId,
      error: getErrorMessage(error),
    });
  }

  logger.info('[Files v1] File dissociation complete', {
    fileId,
    filename,
  });
}