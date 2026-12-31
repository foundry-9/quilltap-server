/**
 * Writer for image-pipeline chat notifications.
 *
 * When an image is produced by one of the three pipelines (story background,
 * character avatar, or the `generate_image` tool), this helper injects a
 * synthetic ASSISTANT-role chat message announcing the image and attaching
 * its file ID. Characters see the announcement in their recent-history
 * context, and vision-capable providers receive the image as multimodal
 * content on the next turn.
 *
 * Attribution by kind:
 *   - `background`      → The Lantern (atmospheric backdrops)
 *   - `avatar`          → Aurora (character model, portrait keeper)
 *   - `character-image` → The Lantern (ad-hoc image on request)
 *
 * The feature is gated by `alertCharactersOfLanternImages` (chat override)
 * and `defaultAlertCharactersOfLanternImages` (project default), falling back
 * to OFF when both are null.
 *
 * Errors never propagate — image generation must never fail because an
 * announcement couldn't be written.
 */

import { linkStoreTakesWrites } from '@/lib/files/link-store-guard';
import { randomUUID } from 'node:crypto';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRepositories } from '@/lib/repositories/factory';
import { NOT_SAVED_KIND } from '@/lib/services/undone-notifications/writer';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { ChatMetadata, MessageEvent, Project } from '@/lib/schemas/types';
import type { RouteAttempt } from '@/lib/schemas/chat.types';
import { isLanternImageAlertEnabled } from './resolver';

export type LanternNotificationKind =
  | { kind: 'avatar'; characterName: string }
  | { kind: 'background' }
  | { kind: 'character-image'; requesterName: string };

/**
 * The Lantern's painter refused the scene and nobody painted it instead. No
 * image, so it has its own writer (`postLanternRefusalNotification`) rather
 * than a branch of the image announcement.
 */
export interface LanternRefusalKind {
  kind: 'background-refused';
  /** Provider of the image profile that refused (e.g. 'GOOGLE'). */
  provider: string;
  /** Its image model. */
  modelName: string;
}

interface PostParams {
  chatId: string;
  /**
   * The picture's link id (`written.linkId` from the storage bridge): what the
   * notice attaches and quotes as the uuid a character hands the image tools.
   * Its `files` row records the same link, so `files.addLink` finds it.
   */
  linkId: string;
  kind: LanternNotificationKind;
  // Generation prompt to quote in the announcement. Callers pass it in
  // because the file row is typically a still-buffered write in the
  // background-job child and not yet readable from the DB.
  prompt?: string | null;
  /**
   * The Concierge's call sheet when the picture was refused on the way and
   * rerouted (`generateImageWithConciergeFailover`). Rendered under the
   * bubble's avatar. Omitted or empty when the first profile answered.
   */
  routeTrail?: RouteAttempt[] | null;
  /**
   * Whether the image alert is on, read by the caller before it wrote the
   * chat (`readLanternImageAlert`). A job handler runs in the job child, where
   * a read after its own buffered `chats` writes sees the pre-job snapshot and
   * trips the read-your-writes warning (#693); it passes this so the writer
   * reads neither `chats` nor `projects`. Absent: the writer reads them itself.
   */
  alertEnabled?: boolean;
}

/**
 * Whether the Lantern's image announcement is on for `chat` (the chat → project
 * ladder). A job handler calls this with the chat it loaded, before its first
 * write to `chats` or `projects`, and hands the answer to
 * `postLanternImageNotification` as `alertEnabled` (#693). Never throws: a
 * failed project read resolves the chat alone.
 */
export async function readLanternImageAlert(
  chat: Pick<ChatMetadata, 'id' | 'projectId' | 'alertCharactersOfLanternImages'>,
): Promise<boolean> {
  let project: Project | null = null;
  if (chat.projectId) {
    try {
      project = await getRepositories().projects.findById(chat.projectId);
    } catch (error) {
      logger.warn('[LanternNotification] Could not read the chat\'s project for the image-alert setting', {
        context: 'lantern-notifications',
        chatId: chat.id,
        projectId: chat.projectId,
        error: getErrorMessage(error),
      });
    }
  }
  const enabled = isLanternImageAlertEnabled(chat, project);
  logger.debug('[LanternNotification] Image alert read ahead of the caller\'s writes', {
    context: 'lantern-notifications',
    chatId: chat.id,
    projectId: chat.projectId ?? null,
    enabled,
  });
  return enabled;
}

function buildContent(kind: LanternNotificationKind, prompt: string | null, fileId: string): string {
  const aim = prompt?.trim();
  // Each branch surfaces the image UUID inline so any character reading the
  // announcement in chat history has the handle required to call
  // describe_image (what is in it?), keep_image (file it) or show_image
  // (hold it up again) on it. Lantern images already ride into vision-capable
  // turns as real attachments — describe_image is for the models that can't
  // see them, and for when a character wants the particulars in words.
  switch (kind.kind) {
    case 'avatar':
      return aim
        ? `Aurora is requesting a new portrait be commissioned for ${kind.characterName}, with the following description which omits unnecessary detail: "${aim}". The previous likeness is retired with due ceremony; the new one is attached here, catalogued under uuid \`${fileId}\`, should anyone care to take a fresh look.`
        : `Aurora is requesting a new portrait be commissioned for ${kind.characterName}. The previous likeness is retired with due ceremony; the new one is attached here, catalogued under uuid \`${fileId}\`, should anyone care to take a fresh look.`;
    case 'background':
      return aim
        ? `The Lantern has projected a new backdrop behind the proceedings, aiming for: "${aim}". The resulting image (uuid \`${fileId}\`) hangs just above, attached for your perusal.`
        : `The Lantern has projected a new backdrop behind the proceedings. The resulting image (uuid \`${fileId}\`) hangs just above, attached for your perusal.`;
    case 'character-image':
      return `The Lantern, acting upon the instructions of ${kind.requesterName}, has produced the following picture, catalogued under uuid \`${fileId}\`. It is attached here, should anyone care to examine it.`;
  }
}

function buildOpaqueContent(kind: LanternNotificationKind, prompt: string | null, fileId: string): string {
  const aim = prompt?.trim();
  switch (kind.kind) {
    case 'avatar':
      return aim
        ? `A new portrait has been commissioned for ${kind.characterName}, with this description (which omits unnecessary detail): "${aim}". The previous likeness is retired; the new one is attached here, catalogued under uuid \`${fileId}\`.`
        : `A new portrait has been commissioned for ${kind.characterName}. The previous likeness is retired; the new one is attached here, catalogued under uuid \`${fileId}\`.`;
    case 'background':
      return aim
        ? `A new background has been generated for this scene, aiming for: "${aim}". The resulting image (uuid \`${fileId}\`) is attached above for your perusal.`
        : `A new background has been generated for this scene. The resulting image (uuid \`${fileId}\`) is attached above for your perusal.`;
    case 'character-image':
      return `A picture has been generated at ${kind.requesterName}'s request, catalogued under uuid \`${fileId}\`. It is attached here for your examination.`;
  }
}

function senderForKind(kind: LanternNotificationKind): 'lantern' | 'aurora' {
  return kind.kind === 'avatar' ? 'aurora' : 'lantern';
}

export async function postLanternImageNotification(params: PostParams): Promise<void> {
  const { chatId, linkId, kind, prompt = null, routeTrail = null, alertEnabled } = params;

  try {
    const repos = getRepositories();

    let enabled: boolean;
    if (alertEnabled !== undefined) {
      enabled = alertEnabled;
    } else {
      const chat = await repos.chats.findById(chatId);
      if (!chat) {
        logger.debug('[LanternNotification] Announcement skipped: chat not found', {
          context: 'lantern-notifications',
          chatId,
        });
        return;
      }
      enabled = await readLanternImageAlert(chat);
    }

    if (!enabled) {
      logger.debug('[LanternNotification] Announcement skipped: image alerts are off for this chat', {
        context: 'lantern-notifications',
        chatId,
        kind: kind.kind,
        preRead: alertEnabled !== undefined,
      });
      return;
    }

    const messageId = randomUUID();
    const now = new Date().toISOString();

    const message: MessageEvent = {
      type: 'message',
      id: messageId,
      role: 'ASSISTANT',
      content: buildContent(kind, prompt, linkId),
      opaqueContent: buildOpaqueContent(kind, prompt, linkId),
      attachments: [linkId],
      createdAt: now,
      participantId: null,
      systemSender: senderForKind(kind),
      systemKind: kind.kind,
      ...(routeTrail && routeTrail.length > 0 ? { routeTrail } : {}),
    };

    await repos.chats.addMessage(chatId, message);

    try {
      // The message as a subject of the picture's link (refactor 4.17 Phase
      // 7; the only record of it since Phase 8 part 2, no `files` row edit).
      const filed = await linkStoreTakesWrites(linkId, 'lantern-notifications');
      if (filed) await repos.docMountLinkMeta.addSubject(linkId, messageId);
      logger.debug(filed ? '[LanternNotification] Filed the picture for its announcement' : '[LanternNotification] The picture\'s store takes no write; it is not filed for its announcement', { context: 'lantern-notifications', chatId, linkId, messageId });
    } catch (linkError) {
      logger.warn('[LanternNotification] Could not link file to message', {
        context: 'lantern-notifications',
        chatId,
        linkId,
        messageId,
        error: getErrorMessage(linkError),
      });
    }

    logger.info('[LanternNotification] Announcement posted', {
      context: 'lantern-notifications',
      chatId,
      linkId,
      messageId,
      kind: kind.kind,
      routeTrailLength: routeTrail?.length ?? 0,
    });
  } catch (error) {
    logger.error('[LanternNotification] Failed to post announcement', {
      context: 'lantern-notifications',
      chatId,
      linkId,
      kind: kind.kind,
      error: getErrorMessage(error),
    }, error as Error);
  }
}

export function buildLanternRefusalContent(refusal: LanternRefusalKind): string {
  return `The Lantern's usual painter (${refusal.provider} ${refusal.modelName}) would not take the scene — called it improper and downed brushes. The backdrop stays as it was.`;
}

export function buildLanternRefusalOpaqueContent(refusal: LanternRefusalKind): string {
  return `Story background refused by ${refusal.provider} ${refusal.modelName} on content grounds; the previous backdrop is unchanged.`;
}

interface PostRefusalParams {
  chatId: string;
  refusal: LanternRefusalKind;
  /** What was tried, ending in the refusal (or the understudy's failure). */
  routeTrail?: RouteAttempt[] | null;
  /**
   * The caller already loaded the chat (a job handler, before its writes):
   * skip the existence read, which would only load it again.
   */
  chatLoaded?: boolean;
}

/**
 * Tell the operator the Lantern's painter refused the backdrop.
 *
 * Not gated by the image-alert setting: that setting decides whether
 * *characters* are shown new pictures, and this is a report to the operator
 * — the Salon's "Try uncensored" button rides on it (identified by
 * `systemKind: 'background-refused'`). It replaces the Concierge's own
 * `refusal-*` bubble for the Lantern (one bubble per refusal). Never throws.
 */
export async function postLanternRefusalNotification(params: PostRefusalParams): Promise<MessageEvent | null> {
  const { chatId, refusal, routeTrail = null, chatLoaded = false } = params;
  try {
    const repos = getRepositories();
    const chat = chatLoaded ? { id: chatId } : await repos.chats.findById(chatId);
    if (!chat) {
      logger.debug('[LanternNotification] Refusal bubble skipped: chat not found', {
        context: 'lantern-notifications',
        chatId,
      });
      return null;
    }

    const message: MessageEvent = {
      type: 'message',
      id: randomUUID(),
      role: 'ASSISTANT',
      content: buildLanternRefusalContent(refusal),
      opaqueContent: buildLanternRefusalOpaqueContent(refusal),
      attachments: [],
      createdAt: new Date().toISOString(),
      participantId: null,
      systemSender: 'lantern',
      systemKind: refusal.kind,
      ...(routeTrail && routeTrail.length > 0 ? { routeTrail } : {}),
    };

    await repos.chats.addMessage(chatId, message);

    logger.info('[LanternNotification] Background refusal posted', {
      context: 'lantern-notifications',
      chatId,
      messageId: message.id,
      provider: refusal.provider,
      modelName: refusal.modelName,
      routeTrailLength: routeTrail?.length ?? 0,
    });
    return message;
  } catch (error) {
    logger.error('[LanternNotification] Failed to post background refusal', {
      context: 'lantern-notifications',
      chatId,
      error: getErrorMessage(error),
    }, error as Error);
    return null;
  }
}

/** A picture that a background job was to make and that its document store would not take. */
export interface PictureNotKept {
  chatId: string;
  /** What the picture is of, for the person: "the backdrop", "the portrait of Ottoline Marsh". */
  picture: string;
  /** The store's refusal, which names the store. */
  refusal: Error;
}

/** How long one note of a picture stands for the next: a frozen store refuses one at every turn. */
const NOT_KEPT_NOTE_STANDS_MS = 24 * 60 * 60 * 1000;

export function buildLanternNotKeptContent({ picture, refusal }: Pick<PictureNotKept, 'picture' | 'refusal'>): string {
  return `The Lantern had ${picture} in hand, and has set the brushes down again: there is nowhere to hang it. ${refusal.message} It will not be painted later of its own accord; ask for it anew when the gallery is open.`;
}

export function buildLanternNotKeptOpaqueContent({ picture, refusal }: Pick<PictureNotKept, 'picture' | 'refusal'>): string {
  return `Picture not made: ${picture}. ${refusal.message} It is not made later by itself.`;
}

/**
 * Tell the operator, and nobody else, that a picture nobody is waiting for was not
 * made or not kept, because its store is frozen or being converted (#1512). The same
 * picture of a chat is told of once a day. Never throws.
 */
export async function postLanternPictureNotKept(given: PictureNotKept): Promise<MessageEvent | null> {
  const { chatId } = given;
  try {
    const { chats } = getRepositories();
    if (!(await chats.findById(chatId))) return null;
    const content = buildLanternNotKeptContent(given);
    const told = (await chats.getMessages(chatId)).some((row) => row.type === 'message'
      && row.systemSender === 'lantern' && row.content === content
      && Date.now() - Date.parse(row.createdAt) < NOT_KEPT_NOTE_STANDS_MS);
    if (told) {
      logger.debug('[LanternNotification] The operator knows already that this picture is not made', { context: 'lantern-notifications', chatId });
      return null;
    }
    const message: MessageEvent = {
      type: 'message',
      id: randomUUID(),
      role: 'ASSISTANT',
      content,
      opaqueContent: buildLanternNotKeptOpaqueContent(given),
      attachments: [],
      createdAt: new Date().toISOString(),
      participantId: null,
      systemSender: 'lantern',
      systemKind: NOT_SAVED_KIND,
      // The operator's own id is no seat, so no character reads the store's name.
      targetParticipantIds: [SINGLE_USER_ID],
    };
    await chats.addMessage(chatId, message);
    logger.info('[LanternNotification] Told the operator of a picture that was not made', { context: 'lantern-notifications', chatId, messageId: message.id });
    return message;
  } catch (error) {
    logger.error('[LanternNotification] Failed to tell of a picture that was not made', { context: 'lantern-notifications', chatId, error: getErrorMessage(error) });
    return null;
  }
}
