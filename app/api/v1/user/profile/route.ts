/**
 * User Profile API v1
 *
 * GET /api/v1/user/profile - Get user profile
 * GET /api/v1/user/profile?action=theme-preference - Get theme preference
 * PUT /api/v1/user/profile - Update user profile
 * PUT /api/v1/user/profile?action=theme-preference - Update theme preference
 * PATCH /api/v1/user/profile?action=set-avatar - Set or clear profile avatar
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler, RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { findUnstoredLegacyRow, legacyRowUrl, resolveStoredFile, storedFileUrl } from '@/lib/files/stored-file-ref';
import { themeRegistry } from '@/lib/themes/theme-registry';
import { ThemePreferenceSchema, type ThemePreference } from '@/lib/themes/types';
import { avatarSchema, themePreferenceUpdateSchema, updateProfileSchema } from '@/lib/api/contract/schemas/user';
import { logger } from '@/lib/logger';
import { getInstanceSettings, updateInstanceSettings } from '@/lib/instance-settings';
import {
  badRequest,
  notFound,
  serverError,
  successResponse,
} from '@/lib/api/responses';
import { API } from '@/lib/api/contract';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req, context) =>
  dispatchAction(
    req,
    API['/api/v1/user/profile'].GET,
    { 'theme-preference': () => handleGetThemePreference(context) },
    () => handleGetProfile(context)
  )
);

async function handleGetThemePreference({ user }: RequestContext): Promise<NextResponse> {
  // The instance's settings, with the defaults before anything is saved.
  const chatSettings = await getInstanceSettings();
  logger.debug('[User Profile v1] Read theme preference', { userId: user.id });

  // Extract theme preference (with fallback to defaults)
  const themePreference: ThemePreference = chatSettings.themePreference ?? {
    activeThemeId: null,
    colorMode: 'system',
  };

  return successResponse({ data: themePreference });
}

async function handleGetProfile({ user, repos }: RequestContext): Promise<NextResponse> {
  // Get full user record from database
  const userRecord = await repos.users.findById(user.id);

  if (!userRecord) {
    return serverError('User not found');
  }

  return successResponse({
    profile: {
      id: userRecord.id,
      email: userRecord.email,
      username: userRecord.username,
      name: userRecord.name,
      image: userRecord.image,
      createdAt: userRecord.createdAt,
      updatedAt: userRecord.updatedAt,
    },
  });
}

// ============================================================================
// PUT Handler
// ============================================================================

export const PUT = createContextHandler(async (req, context) =>
  dispatchAction(
    req,
    API['/api/v1/user/profile'].PUT,
    { 'theme-preference': () => handleUpdateThemePreference(req, context) },
    () => handleUpdateProfile(req, context)
  )
);

async function handleUpdateThemePreference(
  req: NextRequest,
  { user }: RequestContext
): Promise<NextResponse> {
  const body = await req.json();

  // Validate the incoming data
  const validated = themePreferenceUpdateSchema.parse(body);

  // Validate colorMode if provided
  if (validated.colorMode !== undefined) {
    const validModes = ['light', 'dark', 'system'];
    if (!validModes.includes(validated.colorMode)) {
      return badRequest('Invalid color mode. Must be one of: light, dark, system');
    }
  }

  // Validate activeThemeId if provided (and not null)
  if (validated.activeThemeId !== undefined && validated.activeThemeId !== null) {
    if (!themeRegistry.has(validated.activeThemeId)) {
      return badRequest(`Theme not found: ${validated.activeThemeId}`);
    }
  }

  // Get current settings to merge with
  const chatSettings = await getInstanceSettings();
  const currentPreference = chatSettings.themePreference ?? {
    activeThemeId: null,
    colorMode: 'system',
  };

  // Build updated preference
  const updatedPreference: ThemePreference = {
    ...currentPreference,
    ...(validated.activeThemeId !== undefined && { activeThemeId: validated.activeThemeId }),
    ...(validated.colorMode !== undefined && { colorMode: validated.colorMode }),
    ...(validated.customOverrides !== undefined && { customOverrides: validated.customOverrides }),
  };

  // Validate the complete preference
  const validationResult = ThemePreferenceSchema.safeParse(updatedPreference);
  if (!validationResult.success) {
    logger.warn('[User Profile v1] Theme preference validation failed', {
      userId: user.id,
      errors: validationResult.error.issues,
    });
    return badRequest('Invalid theme preference data');
  }

  // Update chat settings with new theme preference (the writer throws if
  // the write fails, which the middleware answers with a 500)
  await updateInstanceSettings({
    themePreference: validationResult.data,
  });

  logger.info('[User Profile v1] Theme preference updated', {
    userId: user.id,
    activeThemeId: validationResult.data.activeThemeId,
    colorMode: validationResult.data.colorMode,
  });

  return successResponse({ data: validationResult.data });
}

async function handleUpdateProfile(req: NextRequest, { user, repos }: RequestContext): Promise<NextResponse> {
  const body = await req.json();
  const validatedData = updateProfileSchema.parse(body);

  const updateData: any = {};

  if (validatedData.name !== undefined) {
    updateData.name = validatedData.name;
  }

  if (validatedData.image !== undefined) {
    updateData.image = validatedData.image || null;
  }

  // Email changes should be handled carefully (may require verification)
  if (validatedData.email !== undefined) {
    if (validatedData.email !== null) {
      const existingUser = await repos.users.findByEmail(validatedData.email);

      if (existingUser && existingUser.id !== user.id) {
        return badRequest('Email already in use');
      }
    }

    updateData.email = validatedData.email;
  }

  const updatedUser = await repos.users.update(user.id, updateData);

  if (!updatedUser) {
    return serverError('Failed to update profile');
  }

  logger.info('[User Profile v1] Profile updated', { userId: user.id });

  return successResponse({
    profile: {
      id: updatedUser.id,
      email: updatedUser.email,
      username: updatedUser.username,
      name: updatedUser.name,
      image: updatedUser.image,
      createdAt: updatedUser.createdAt,
      updatedAt: updatedUser.updatedAt,
    },
  });
}

// ============================================================================
// PATCH Handler - Avatar
// ============================================================================

export const PATCH = createContextHandler(async (req, context) =>
  dispatchAction(req, API['/api/v1/user/profile'].PATCH, { 'set-avatar': () => handleSetAvatar(req, context) })
);

async function handleSetAvatar(req: NextRequest, { user, repos }: RequestContext): Promise<NextResponse> {
  const body = await req.json();
  const { imageId } = avatarSchema.parse(body);

  // If imageId is provided, verify it: a stored file's link id or a
  // `files.id`, resolved through the stored-file door. The profile records the
  // link's stable URL (refactor 4.17, Phase 3).
  let imageUrl: string | null = null;
  if (imageId) {
    const resolved = await resolveStoredFile(imageId, repos);
    if (resolved) {
      // Verify the file is a picture: the row's category where a row
      // describes it, else the link's type.
      const fileEntry = await repos.files.findByIdOrMountLinkId(imageId);
      const validCategories = ['IMAGE', 'AVATAR'];
      if (fileEntry ? !validCategories.includes(fileEntry.category) : !(resolved.link.originalMimeType ?? '').startsWith('image/')) {
        logger.warn('[User Profile v1] File category invalid for avatar', {
          fileId: imageId,
          category: fileEntry?.category ?? null,
          mimeType: resolved.link.originalMimeType ?? null,
        });
        return badRequest(`Invalid file category. Expected IMAGE or AVATAR, got ${fileEntry?.category ?? resolved.link.originalMimeType ?? 'unknown'}`);
      }
      imageUrl = storedFileUrl(resolved.linkId);
    } else {
      // A legacy row no store holds is served from the row, as before 4.17,
      // until Phase 4's boot step files it into a store.
      const unstored = await findUnstoredLegacyRow(imageId, repos);
      if (!unstored) {
        logger.warn('[User Profile v1] File not found for avatar', {
          fileId: imageId,
          userId: user.id,
        });
        return notFound('File');
      }
      if (!['IMAGE', 'AVATAR'].includes(unstored.category)) {
        return badRequest(`Invalid file category. Expected IMAGE or AVATAR, got ${unstored.category}`);
      }
      logger.debug('[User Profile v1] Avatar set from an unstored legacy row', { fileId: imageId });
      imageUrl = legacyRowUrl(unstored.id);
    }
  }

  // Update user with the image URL (the stored file's stable URL) or null
  const updatedUser = await repos.users.update(user.id, { image: imageUrl });

  if (!updatedUser) {
    logger.warn('[User Profile v1] User not found during avatar update', { userId: user.id });
    return notFound('User');
  }

  logger.info('[User Profile v1] Avatar updated', {
    userId: user.id,
    imageId: imageId || null,
    imageUrl,
  });

  return successResponse({
    profile: {
      id: updatedUser.id,
      email: updatedUser.email,
      username: updatedUser.username,
      name: updatedUser.name,
      image: updatedUser.image,
      createdAt: updatedUser.createdAt,
      updatedAt: updatedUser.updatedAt,
    },
  });
}
