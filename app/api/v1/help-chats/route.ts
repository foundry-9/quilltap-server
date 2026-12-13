/**
 * Help Chats API v1 - Collection Endpoint
 *
 * GET /api/v1/help-chats - List help chats for current user
 * POST /api/v1/help-chats - Create a new help chat
 * GET /api/v1/help-chats?action=eligibility - Get eligible help characters
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { createServiceLogger } from '@/lib/logging/create-logger';
import type { ChatParticipantBaseInput, ChatEvent } from '@/lib/schemas/types';
import { notFound, badRequest, created, successResponse } from '@/lib/api/responses';
import { enrichParticipantSummary } from '@/lib/services/chat-enrichment.service';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { pickHelpCharacterProfile } from '@/lib/services/help-chat/help-profile';
import { API } from '@/lib/api/contract';
import { createHelpChatSchema } from '@/lib/api/contract/schemas/help-chats';
import { findStoredFilesBySubject } from '@/lib/files/stored-file-records';
import { storedFileUrl } from '@/lib/files/stored-file-ref';

const logger = createServiceLogger('HelpChatsRoute');

type Repos = RepositoryContainer;


// ============================================================================
// Handler Functions
// ============================================================================

/**
 * List help chats for the current user
 */
async function handleList(_req: NextRequest, context: RequestContext) {
  const { user, repos } = context;

  const allChats = await repos.chats.findAll();
  const helpChats = allChats
    .filter((c: any) => c.chatType === 'help')
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

  const enrichedChats = await Promise.all(
    helpChats.map(async (chat) => {
      const enrichedParticipants = await Promise.all(
        chat.participants.map((p) => enrichParticipantSummary(p, repos))
      );

      // Get message count
      const messages = await repos.chats.getMessages(chat.id);
      const messageCount = messages.length;

      return {
        id: chat.id,
        title: chat.title,
        updatedAt: chat.updatedAt,
        participants: enrichedParticipants,
        messageCount,
        helpPageUrl: chat.helpPageUrl || null,
      };
    })
  );

  return successResponse({ chats: enrichedChats });
}

/**
 * Get eligible help characters
 */
async function handleEligibility(_req: NextRequest, context: RequestContext) {
  const { user, repos } = context;

  const characters = await repos.characters.findAll();
  const helpCharacters = characters.filter((c: any) => c.defaultHelpToolsEnabled === true);

  // The profiles once; each character's pick is the same one creation and
  // the orchestrator make, so "eligible" is exactly "has a profile to run on".
  const profiles = await repos.connections.findAll();

  const eligibleCharacters = [];
  for (const char of helpCharacters) {
    const charAny = char as any;

    const runsOn = pickHelpCharacterProfile(char, profiles);
    const hasToolCapable = runsOn !== null;

    // Get avatar
    let avatarUrl: string | null = charAny.avatarUrl || null;
    if (!avatarUrl) {
      // The first file filed for the character (its link subjects). Tags are
      // tag ids, so the old preference for one tagged 'avatar' never matched
      // (on `files` rows either) and is gone.
      const images = await findStoredFilesBySubject(char.id, repos);
      const avatarImg = images[0];
      if (avatarImg) avatarUrl = storedFileUrl(avatarImg.linkId);
      logger.debug('Help character avatar from its filed pictures', {
        characterId: char.id,
        filed: images.length,
        linkId: avatarImg?.linkId ?? null,
      });
    }

    eligibleCharacters.push({
      id: char.id,
      name: charAny.name,
      avatarUrl,
      defaultHelpToolsEnabled: true,
      connectionProfileId: runsOn?.id ?? null,
      hasToolCapableProfile: hasToolCapable,
    });
  }

  const eligible = eligibleCharacters.some((c) => c.hasToolCapableProfile);
  const reasons: string[] = [];
  if (helpCharacters.length === 0) reasons.push('No characters have help tools enabled');
  if (!eligible && helpCharacters.length > 0) reasons.push('No tool-capable connection profiles available');

  return successResponse({ eligible, characters: eligibleCharacters, reasons });
}

/**
 * Create a new help chat
 */
async function handleCreate(req: NextRequest, context: RequestContext) {
  const { user, repos } = context;

  const body = await req.json();
  const validatedData = createHelpChatSchema.parse(body);

  // Validate all characters exist and at least one has help tools enabled
  const characters = [];
  let hasHelpEnabled = false;
  for (const charId of validatedData.characterIds) {
    const character = await repos.characters.findById(charId);
    if (!character) {
      return notFound('Character');
    }
    characters.push(character);
    if ((character as any).defaultHelpToolsEnabled) {
      hasHelpEnabled = true;
    }
  }

  if (!hasHelpEnabled) {
    return badRequest('At least one character must have help tools enabled');
  }

  // Build participants. Each runs on the profile the eligibility list
  // promised: the character's own when it allows tools, else the default or
  // first profile that does. A help character with nothing to run on is
  // stored with null; the orchestrator resolves again at send time.
  const profiles = await repos.connections.findAll();
  const now = new Date().toISOString();
  const participants: ChatParticipantBaseInput[] = [];
  for (let i = 0; i < characters.length; i++) {
    const char = characters[i] as any;
    const connectionProfileId = pickHelpCharacterProfile(char, profiles)?.id ?? null;
    logger.debug('Help chat participant profile', {
      characterId: char.id,
      ownDefaultProfileId: char.defaultConnectionProfileId ?? null,
      connectionProfileId,
    });
    participants.push({
      id: crypto.randomUUID(),
      type: 'CHARACTER',
      characterId: char.id,
      controlledBy: 'llm',
      connectionProfileId,
      imageProfileId: null,
      displayOrder: i,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  }

  // Create the chat
  const firstChar = characters[0] as any;
  const chat = await repos.chats.create({
    participants,
    title: `Help: ${firstChar.name}`,
    chatType: 'help',
    helpPageUrl: validatedData.pageUrl,
  });

  // Add initial system message
  const systemMessage: ChatEvent = {
    type: 'message',
    id: crypto.randomUUID(),
    role: 'SYSTEM',
    content: `Help chat initiated for page: ${validatedData.pageUrl}`,
    attachments: [],
    createdAt: new Date().toISOString(),
  };
  await repos.chats.addMessage(chat.id, systemMessage);

  // Enrich participants for response
  const enrichedParticipants = await Promise.all(
    chat.participants.map((p) => enrichParticipantSummary(p, repos))
  );

  logger.info('Help chat created', {
    chatId: chat.id,
    userId: user.id,
    characterCount: characters.length,
    pageUrl: validatedData.pageUrl,
  });

  return created({ chat: { ...chat, participants: enrichedParticipants } });
}

// ============================================================================
// Route Handlers
// ============================================================================

/**
 * GET /api/v1/help-chats
 * List help chats or check eligibility
 */
export const GET = createContextHandler(async (req, context) =>
  dispatchAction(
    req,
    API['/api/v1/help-chats'].GET,
    { eligibility: () => handleEligibility(req, context) },
    () => handleList(req, context)
  )
);

/**
 * POST /api/v1/help-chats
 * Create a new help chat
 */
export const POST = createContextHandler(async (req, context) => {
  return handleCreate(req, context);
});
