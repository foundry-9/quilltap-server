/**
 * Title Update Job Handler
 *
 * Handles TITLE_UPDATE background jobs by evaluating whether a chat
 * needs a new title based on recent conversation content.
 *
 * Driven by `checkAndGenerateSummaryIfNeeded` in `lib/chat/context-summary.ts`,
 * which enqueues one of these jobs at each title checkpoint
 * (see `shouldCheckTitleAtInterchange`). Running through the queue means the
 * cheap-LLM call and the resulting `repos.chats.update` flush back to the
 * parent via the child-write-buffer pattern — running this inline inside an
 * autonomous-room-turn handler used to drop the write on the floor.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { isHelpLikeChatType } from '@/lib/schemas/chat.types';
import { getRepositories } from '@/lib/repositories/factory';
import {
  considerTitleUpdate,
  considerHelpChatTitleUpdate,
  extractRoomConversation,
  throwIfLostToTimeout,
} from '@/lib/memory/cheap-llm-tasks';
import { getCheapLLMProvider, CheapLLMConfig, resolveUncensoredCheapLLMSelection } from '@/lib/llm/cheap-llm';
import { logger } from '@/lib/logger';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override';
import { createTitleGenerationEvent } from '@/lib/services/system-events.service';
import { estimateMessageCost } from '@/lib/services/cost-estimation.service';
import type { TitleUpdatePayload } from '../queue-service';
import { applyAutoTitle } from '@/lib/chat/auto-title';
import { loadSpeakerNames } from '@/lib/chat/speaker-names';
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

/**
 * Handle a title update job
 */
export async function handleTitleUpdate(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as TitleUpdatePayload;
  const repos = getRepositories();

  // Get the chat metadata
  const chat = await repos.chats.findById(payload.chatId);
  if (!chat) {
    throw new Error(`Chat not found: ${payload.chatId}`);
  }

  // Respect the user's choice: a manually-renamed chat is never re-titled by
  // the cheap LLM. Still advance the checkpoint cursor so we don't keep
  // re-firing at the same interchange.
  if (chat.isManuallyRenamed) {
    await repos.chats.update(payload.chatId, {
      lastRenameCheckInterchange: payload.currentInterchange,
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  const isHelpChat = isHelpLikeChatType(chat.chatType);

  // Get connection profile
  const connectionProfile = await repos.connections.findById(payload.connectionProfileId);
  if (!connectionProfile) {
    throw new Error(`Connection profile not found: ${payload.connectionProfileId}`);
  }

  // Get user's chat settings for cheap LLM config
  const chatSettings = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES });

  // Get available profiles for cheap LLM selection
  const availableProfiles = await repos.connections.findAll();

  // Convert settings to config (handle null -> undefined conversion)
  const cheapLLMConfig: CheapLLMConfig = {
    strategy: chatSettings.cheapLLMSettings.strategy,
    userDefinedProfileId: chatSettings.cheapLLMSettings.userDefinedProfileId || undefined,
    defaultCheapProfileId: chatSettings.cheapLLMSettings.defaultCheapProfileId || undefined,
    fallbackToLocal: chatSettings.cheapLLMSettings.fallbackToLocal,
  };

  // Get cheap LLM selection
  let cheapLLMSelection = getCheapLLMProvider(
    connectionProfile,
    cheapLLMConfig,
    availableProfiles
  );
  if (!cheapLLMSelection) {
    logger.warn('[Title Update] No cheap LLM available', {
      jobId: job.id,
      chatId: payload.chatId,
    });
    // Advance the cursor so a misconfigured / unavailable cheap LLM doesn't
    // re-fire this same job every following turn. The next checkpoint
    // (e.g., 3 → 5 → 7 → 10) will try again — by which point the
    // configuration may have been fixed.
    await repos.chats.update(payload.chatId, {
      lastRenameCheckInterchange: payload.currentInterchange,
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  // Unmoderated chats go to the uncensored desk to avoid content refusals
  // (the policy's `routeDirect`); off duty or Locked, they never do.
  const conciergePolicy = resolveConciergeSettings(chatSettings, chat);
  if (shouldUseUncensoredRoute(chat)) {
    cheapLLMSelection = resolveUncensoredCheapLLMSelection(
      cheapLLMSelection,
      true,
      conciergePolicy,
      availableProfiles
    );
  }

  // Get chat messages
  const allMessages = await repos.chats.getMessages(payload.chatId);

  // Extract only visible conversational messages (USER/ASSISTANT, tool artifacts stripped)
  const chatMessages = extractRoomConversation(allMessages);

  // Use last 5 messages or fewer if the chat is shorter
  const recentMessages = chatMessages.slice(-5);

  if (recentMessages.length === 0) {
    return;
  }

  // Get existing summary for context
  const existingContext = chat.contextSummary || chat.title;

  // Label the transcript by speaker, never by role.
  const speakerNames = await loadSpeakerNames(chat);
  logger.debug('[Title Update] Considering title', {
    jobId: job.id,
    chatId: payload.chatId,
    lines: recentMessages.length,
    namedSeats: speakerNames.size,
  });

  // Evaluate whether title needs updating (help chats use a different prompt)
  const result = isHelpChat
    ? await considerHelpChatTitleUpdate(
        chat.title,
        recentMessages,
        existingContext,
        cheapLLMSelection,
        SINGLE_USER_ID,
        payload.chatId,
        speakerNames,
      )
    : await considerTitleUpdate(
        chat.title,
        recentMessages,
        existingContext,
        cheapLLMSelection,
        SINGLE_USER_ID,
        payload.chatId,
        speakerNames,
      );

  if (!result.success) {
    logger.warn(`[Title Update] Failed for chat ${payload.chatId}: ${result.error}`);
    // Before the cursor is burned: a timeout means the check never ran, and
    // burning the checkpoint over it would skip the rename entirely rather
    // than defer it (bug 107).
    throwIfLostToTimeout(result, 'title-update');
    // Advance the cursor so a persistently-failing cheap LLM (e.g., an
    // exhausted OpenAI quota) doesn't re-fire this same job every following
    // turn — `shouldCheckTitleAtInterchange` keeps crossing checkpoint 2 as
    // long as the cursor sits at 0. Burning the current checkpoint on a
    // failure means a transient one-off failure will skip this title check,
    // but the next checkpoint (3 → 5 → 7 → 10 → …) still gets its chance.
    await repos.chats.update(payload.chatId, {
      lastRenameCheckInterchange: payload.currentInterchange,
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  // Record the title-consideration LLM spend as a system event (matches the
  // legacy inline path so users still see the token / cost trace). It is a
  // chats write, so on the rename path it waits until applyAutoTitle has
  // re-read the chat: in the job child, a read after the job's own write on
  // the same table raises the read-your-writes warning (#647).
  const recordTitleCost = async () => {
    const usage = result.usage;
    if (!usage || !(usage.promptTokens > 0 || usage.completionTokens > 0)) return;

    try {
      const costResult = await estimateMessageCost(
        cheapLLMSelection.provider,
        cheapLLMSelection.modelName,
        usage.promptTokens,
        usage.completionTokens,
      );
      await createTitleGenerationEvent(
        payload.chatId,
        usage,
        cheapLLMSelection.provider,
        cheapLLMSelection.modelName,
        costResult.cost,
      );
    } catch (e) {
      logger.error('[Title Update] Failed to create system event:', {}, e instanceof Error ? e : new Error(String(e)));
    }
  };

  if (!result.result || !result.result.needsNewTitle || !result.result.suggestedTitle) {
    await recordTitleCost();
    // Distinguish a genuine "no" from a verdict we could not read. The cheap
    // LLM asking for a rename and handing us nothing usable is a defect, not a
    // decision (bug 96), and burning the checkpoint on it silently is how the
    // chat kept its generic title — and never got a story background, since
    // that queues off a successful rename below.
    if (result.result?.needsNewTitle && !result.result.suggestedTitle) {
      logger.warn('[Title Update] Rename requested with no usable title — checkpoint burned', {
        context: 'background-jobs.title-update',
        chatId: payload.chatId,
        currentInterchange: payload.currentInterchange,
        reason: result.result.reason,
      });
    }

    // No rename needed — but still advance the checkpoint so we don't
    // re-evaluate at the same interchange on every following turn.
    await repos.chats.update(payload.chatId, {
      lastRenameCheckInterchange: payload.currentInterchange,
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  logger.info(
    `[Title Update] Chat ${payload.chatId} - needsNewTitle: true, reason: ${result.result.reason}`,
  );

  // The chokepoint re-reads the chat (a hand rename during the LLM call
  // still wins) and queues the story background when the title changed.
  // The cost event comes after that re-read. If the rename throws, the job
  // fails and the child discards every buffered write, the event included.
  await applyAutoTitle({
    userId: SINGLE_USER_ID,
    chatId: payload.chatId,
    title: result.result.suggestedTitle,
    chatSettings,
    extraPatch: { lastRenameCheckInterchange: payload.currentInterchange },
    source: 'title-check',
  });
  await recordTitleCost();
}
