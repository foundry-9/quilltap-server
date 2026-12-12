/**
 * Resolver for the "alert characters of Lantern images" setting.
 *
 * A chat-setting ladder row (`lanternImageAlerts`: chat → project → off,
 * `lib/settings/chat-ladder.ts`); a null/undefined value at the inner layer
 * means "inherit from outer layer". There is no instance setting.
 */

import type { ChatMetadata, Project } from '@/lib/schemas/types';
import { logger } from '@/lib/logger';
import { resolveChatSetting } from '@/lib/settings/chat-ladder';

export function isLanternImageAlertEnabled(
  chat: Pick<ChatMetadata, 'alertCharactersOfLanternImages'> | null | undefined,
  project: Pick<Project, 'defaultAlertCharactersOfLanternImages'> | null | undefined
): boolean {
  const { value, source } = resolveChatSetting('lanternImageAlerts', { chat, project });
  logger.debug('[Lantern] Resolved image-alert setting', {
    context: 'lantern-notifications.resolver',
    enabled: value,
    source,
  });
  return value;
}
