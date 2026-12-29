/**
 * Background Job Handler Registry
 *
 * Maps job types to their handler functions.
 */

import { BackgroundJobType } from '@/lib/schemas/types';
import { handleMemoryExtraction } from './memory-extraction';
import { handleContextSummary } from './context-summary';
import { handleTitleUpdate } from './title-update';
import { handleLLMLogCleanup } from './llm-log-cleanup';
import { handleEmbeddingGenerate } from './embedding-generate';
import { handleEmbeddingRefit } from './embedding-refit';
import { handleEmbeddingReindexAll } from './embedding-reindex';
import { handleEmbeddingReapplyProfile } from './embedding-reapply-profile';
import { handleStoryBackgroundGeneration } from './story-background';
import { handleChatDangerClassification } from './chat-danger-classification';
import { handleSceneStateTracking } from './scene-state-tracking';
import { handleCharacterAvatarGeneration } from './character-avatar';
import { handleWardrobeItemImageGeneration } from './wardrobe-item-image';
import { handleConversationRender } from './conversation-render';
import { handleMemoryMaintenance } from './memory-maintenance';
import { handleMemoryRegenerateChat } from './memory-regenerate-chat';
import { handleMemoryRegenerateAll } from './memory-regenerate-all';
import { handleWardrobeOutfitAnnouncement } from './wardrobe-announcement';
import { handleAutonomousRoomTurn } from './autonomous-room-turn';
import { handleAutonomousRoomScheduleTick } from './autonomous-room-schedule-tick';
import { handleCarinaMemoryExtraction } from './carina-memory-extraction';
import { handleEstablishedFactMemories } from './established-fact-memories';
import { handleDisguiseRevealMemories } from './disguise-reveal-memories';
import { handleCharacterHeadShouldersBackfill } from './character-headshoulders-backfill';
import { handleRegenerateConversationSummaries } from './regenerate-conversation-summaries';
import { handleHistorySweep } from './history-sweep';

/**
 * Job handler function type
 */
export type JobHandler = (job: import('@/lib/schemas/types').BackgroundJob) => Promise<void>;

/**
 * Handler registry
 */
const handlers: Record<BackgroundJobType, JobHandler> = {
  MEMORY_EXTRACTION: handleMemoryExtraction,
  CONTEXT_SUMMARY: handleContextSummary,
  TITLE_UPDATE: handleTitleUpdate,
  LLM_LOG_CLEANUP: handleLLMLogCleanup,
  EMBEDDING_GENERATE: handleEmbeddingGenerate,
  EMBEDDING_REFIT: handleEmbeddingRefit,
  EMBEDDING_REINDEX_ALL: handleEmbeddingReindexAll,
  EMBEDDING_REAPPLY_PROFILE: handleEmbeddingReapplyProfile,
  STORY_BACKGROUND_GENERATION: handleStoryBackgroundGeneration,
  CHAT_DANGER_CLASSIFICATION: handleChatDangerClassification,
  SCENE_STATE_TRACKING: handleSceneStateTracking,
  CHARACTER_AVATAR_GENERATION: handleCharacterAvatarGeneration,
  WARDROBE_ITEM_IMAGE_GENERATION: handleWardrobeItemImageGeneration,
  CONVERSATION_RENDER: handleConversationRender,
  MEMORY_MAINTENANCE: handleMemoryMaintenance,
  MEMORY_REGENERATE_CHAT: handleMemoryRegenerateChat,
  MEMORY_REGENERATE_ALL: handleMemoryRegenerateAll,
  WARDROBE_OUTFIT_ANNOUNCEMENT: handleWardrobeOutfitAnnouncement,
  AUTONOMOUS_ROOM_TURN: handleAutonomousRoomTurn,
  AUTONOMOUS_ROOM_SCHEDULE_TICK: handleAutonomousRoomScheduleTick,
  CARINA_MEMORY_EXTRACTION: handleCarinaMemoryExtraction,
  ESTABLISHED_FACT_MEMORIES: handleEstablishedFactMemories,
  DISGUISE_REVEAL_MEMORIES: handleDisguiseRevealMemories,
  CHARACTER_HEADSHOULDERS_BACKFILL: handleCharacterHeadShouldersBackfill,
  REGENERATE_CONVERSATION_SUMMARIES: handleRegenerateConversationSummaries,
  HISTORY_SWEEP: handleHistorySweep,
};

/**
 * Get the handler for a job type
 */
export function getHandler(type: BackgroundJobType): JobHandler {
  const handler = handlers[type];
  if (!handler) {
    throw new Error(`No handler registered for job type: ${type}`);
  }
  return handler;
}

// Re-export handlers
export { handleMemoryExtraction };
export { handleContextSummary };
export { handleTitleUpdate };
export { handleLLMLogCleanup };
export { handleEmbeddingGenerate };
export { handleEmbeddingRefit };
export { handleEmbeddingReindexAll };
export { handleEmbeddingReapplyProfile };
export { handleStoryBackgroundGeneration };
export { handleChatDangerClassification };
export { handleSceneStateTracking };
export { handleCharacterAvatarGeneration };
export { handleConversationRender };
export { handleMemoryMaintenance };
export { handleMemoryRegenerateChat };
export { handleMemoryRegenerateAll };
export { handleWardrobeOutfitAnnouncement };
export { handleAutonomousRoomTurn };
export { handleAutonomousRoomScheduleTick };
export { handleCarinaMemoryExtraction };
export { handleEstablishedFactMemories };
export { handleDisguiseRevealMemories };
export { handleCharacterHeadShouldersBackfill };
export { handleRegenerateConversationSummaries };
