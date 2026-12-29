/**
 * Image Profile Resolution
 *
 * The one place a picture's image profile is chosen: story backgrounds
 * (`resolveImageProfileForChat`), wardrobe item pictures
 * (`resolveWardrobeImageProfile`) and character avatars
 * (`resolveAvatarImageProfile`). Each checks a candidate exists and is usable
 * — carries an API key, or its provider needs none (`isStoredProfileUsable`,
 * profile-kernel spec §5.8) — before taking it.
 */

import { logger } from '@/lib/logger';
import type { ChatMetadata } from '@/lib/schemas/types';
import { getInstanceSettings, type InstanceSettings } from '@/lib/instance-settings';
import { walkChatSetting } from '@/lib/settings/chat-ladder';
import { isStoredProfileUsable } from '@/lib/profiles/resolve-api-key';

const LOG_CONTEXT = 'image-gen.profile-resolution';

/** Minimal profile shape returned by findById/findDefault */
interface ProfileResult {
  id: string;
  provider?: string | null;
  apiKeyId?: string | null;
}

/** Whether a candidate exists and is usable (a key, or a provider that needs none). */
function usableProfile<P extends ProfileResult>(profile: P | null): profile is P {
  return !!profile && isStoredProfileUsable(profile);
}

/** Minimal project shape needed for image profile resolution */
interface ProjectResult {
  defaultImageProfileId?: string | null;
}

/** Minimal repository interface for image profile resolution */
interface ImageProfileRepo {
  findById(id: string): Promise<ProfileResult | null>;
  findDefault(): Promise<ProfileResult | null>;
}

/** Minimal repository interface for project lookup */
interface ProjectRepo {
  findById(id: string): Promise<ProjectResult | null>;
}

/**
 * Resolve the image profile to use for story background generation.
 *
 * Priority order (the chat-setting ladder's `storyBackgroundImageProfile`
 * row, in rule order since 4.17):
 * 1. Chat-level image profile (most specific)
 * 2. Project-level default image profile (if chat belongs to a project)
 * 3. Story backgrounds default image profile (the Story Backgrounds card)
 * 4. User's default image profile
 *
 * Each candidate is verified to exist and be usable (an API key, or a
 * provider that needs none); the user's default only to be usable. The project and the
 * default are read only when the walk reaches them.
 *
 * @param chat - The chat metadata
 * @param chatSettings - The chat settings (nullable for API route contexts)
 * @param repos - The repositories (or an object with imageProfiles and optionally projects)
 * @returns The image profile ID to use, or null if none available
 */
export async function resolveImageProfileForChat(
  chat: ChatMetadata,
  chatSettings: InstanceSettings | null,
  repos: { imageProfiles: ImageProfileRepo; projects?: ProjectRepo }
): Promise<string | null> {
  const projectRepo = repos.projects;
  const projectId = chat.projectId;
  const found = await walkChatSetting(
    'storyBackgroundImageProfile',
    { chat, instance: chatSettings },
    async (candidateId, source): Promise<string | undefined> => {
      // The default rung is already checked for usability by its loader.
      if (source === 'default') return candidateId ?? undefined;
      if (!candidateId) return undefined;
      const profile = await repos.imageProfiles.findById(candidateId);
      if (usableProfile(profile)) return profile.id;
      logger.debug('[ProfileResolution] Story background candidate unusable; trying the next', {
        context: LOG_CONTEXT,
        source,
        candidateId,
        found: !!profile,
      });
      return undefined;
    },
    {
      // Read only if the walk reaches the project, as before.
      project: projectId && projectRepo ? () => projectRepo.findById(projectId) : undefined,
      instanceDefaultImageProfileId: async () => {
        const defaultProfile = await repos.imageProfiles.findDefault();
        return usableProfile(defaultProfile) ? defaultProfile.id : null;
      },
    },
  );

  logger.debug('[ProfileResolution] Story background image profile resolved', {
    context: LOG_CONTEXT,
    chatId: chat.id,
    profileId: found?.value ?? null,
    source: found?.source ?? null,
  });
  return found?.value ?? null;
}

/** Minimal repository interface for wardrobe image profile resolution */
interface WardrobeProfileRepos<P extends ProfileResult> {
  imageProfiles: {
    findById(id: string): Promise<P | null>;
    findDefault(): Promise<P | null>;
  };
}

/**
 * Resolve the image profile that draws a wardrobe item's picture.
 *
 * Priority order:
 * 1. The per-generation override (the editor's "▾" pick)
 * 2. `chatSettings.wardrobeImageSettings.imageProfileId` (Settings → Images)
 * 3. The user's default image profile
 *
 * Each candidate must exist and be usable (an API key, or a provider that
 * needs none) — the same three checks `resolveImageProfileForChat` makes. The Lantern's
 * `storyBackgroundsSettings.defaultImageProfileId` is deliberately NOT
 * consulted: the backdrop desk is chosen for landscapes, not for a garment a
 * provider might refuse.
 *
 * @throws InvalidSettingError when no override was usable and the saved choice
 *   is damaged: the default profile may be a provider nobody chose
 */
export async function resolveWardrobeImageProfile<P extends ProfileResult>(
  repos: WardrobeProfileRepos<P>,
  override?: string | null,
): Promise<P | null> {
  if (override) {
    const profile = await repos.imageProfiles.findById(override);
    if (usableProfile(profile)) return profile;
  }

  const settings = await getInstanceSettings({ require: ['wardrobeImageSettings'] });
  const designatedId = settings.wardrobeImageSettings?.imageProfileId;
  if (designatedId) {
    const profile = await repos.imageProfiles.findById(designatedId);
    if (usableProfile(profile)) return profile;
  }

  const fallback = await repos.imageProfiles.findDefault();
  if (usableProfile(fallback)) return fallback;

  return null;
}

/** Minimal repository interface for avatar image profile resolution */
interface AvatarProfileRepos<P extends ProfileResult> {
  imageProfiles: {
    findById(id: string): Promise<P | null>;
    findDefault(): Promise<P | null>;
  };
}

/**
 * Resolve the image profile that paints a character's avatar — the chat
 * avatar job (queued by the wardrobe triggers, the regenerate button and the
 * toggle-on sweep) and the wardrobe dialog's out-of-chat preview.
 *
 * Priority order:
 * 1. The one-shot override (the wardrobe dialog's model pick)
 * 2. The chat's own image profile, when there is a chat
 * 3. The user's default image profile
 *
 * Each candidate must exist and be usable (an API key, or a provider that
 * needs none) — the checks `resolveImageProfileForChat` and
 * `resolveWardrobeImageProfile` make. A candidate that fails them is passed
 * over for the next rather than handed to a job that would only skip for want
 * of a key.
 */
export async function resolveAvatarImageProfile<P extends ProfileResult>(
  repos: AvatarProfileRepos<P>,
  options: {
    override?: string | null;
    chat?: Pick<ChatMetadata, 'imageProfileId'> | null;
  } = {},
): Promise<P | null> {
  if (options.override) {
    const profile = await repos.imageProfiles.findById(options.override);
    if (usableProfile(profile)) return profile;
    logger.debug('[ProfileResolution] Avatar override profile unusable; falling back', {
      context: LOG_CONTEXT,
      override: options.override,
      found: !!profile,
    });
  }

  const chatProfileId = options.chat?.imageProfileId;
  if (chatProfileId) {
    const profile = await repos.imageProfiles.findById(chatProfileId);
    if (usableProfile(profile)) return profile;
    logger.debug('[ProfileResolution] Chat image profile unusable for avatars; falling back', {
      context: LOG_CONTEXT,
      chatProfileId,
      found: !!profile,
    });
  }

  const fallback = await repos.imageProfiles.findDefault();
  if (usableProfile(fallback)) return fallback;

  logger.debug('[ProfileResolution] No usable avatar image profile', { context: LOG_CONTEXT });
  return null;
}
