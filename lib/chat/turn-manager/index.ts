/**
 * Turn Manager Module
 * Multi-Character Chat System - Phase 2
 *
 * Provides turn-based dialogue management for multi-character chats.
 * Handles turn selection algorithm, queue management, and turn state tracking.
 *
 * @module lib/chat/turn-manager
 */

// Types
export type {
  TurnState,
  TurnSelectionResult,
  CalculateTurnStateOptions,
} from './types';

// State management
export {
  createInitialTurnState,
  calculateTurnStateFromHistory,
  updateTurnStateAfterMessage,
  computeSpokenThisCycleAfterMessage,
  computeSpokenThisCycleAfterSkip,
  turnClosesCycle,
  computeCycleOrderAfterMessage,
  computeCycleOrderAfterSkip,
  computeTurnQueueAfterMessage,
  computeTurnQueueAfterSkip,
} from './state';

// Turn selection
export { selectNextSpeaker, selectNextSpeakerAfterUserMessage } from './selection';

// Cycle rotation — drawn once per cycle, then followed
export {
  parseCycleOrder,
  cycleCandidates,
  drawCycleOrder,
  pickFromCycleOrder,
  resolveCycleOrder,
} from './cycle-order';
export type { CycleOrderChat, CycleOrderRepos } from './cycle-order';

// Room characters — the one batched read behind every talkativeness map
export { loadRoomCharacters } from './room-characters';
export type { RoomCharacterRepos, LoadRoomCharactersOptions } from './room-characters';

// "Nothing to add" turn-skipping — shared pure logic
export {
  NOTHING_TO_ADD_SENTINEL,
  TURN_PASS_SYSTEM_KIND,
  isTurnPassMessage,
  detectSkipSentinel,
  findSkippedSinceLastSubstantive,
  isFirstCharacterTurn,
  isRecentlyAddressed,
  qualifiesForTurnSkipping,
  computeSkipEligibility,
} from './skip-signal';
export type {
  DetectSkipResult,
  MustSpeakReason,
  ComputeSkipEligibilityOptions,
  SkipEligibility,
} from './skip-signal';

// Raised-hand yielding — shared pure logic (who has a hand up: lib/chat/turn-control.ts)
export {
  YIELD_SENTINEL,
  TURN_YIELD_SYSTEM_KIND,
  detectYieldSentinel,
  isGestureOnlyReply,
  buildTurnYieldInstruction,
} from './yield-signal';
export type { DetectYieldResult } from './yield-signal';

// Queue management
export {
  addToQueue,
  parseTurnQueue,
  removeFromQueue,
  popFromQueue,
  nudgeParticipant,
  resetCycleForUserSkip,
} from './queue';

// Utilities
export {
  getQueuePosition,
  isParticipantsTurn,
  isUsersTurn,
  getSelectionExplanation,
  findUserParticipant,
  findActiveUserParticipant,
  isUserDrivenSeat,
  resolveFloorSeatId,
  findUserControlledParticipants,
  getPresentCharacterSeats,
  getActiveCharacterParticipants,
  getActiveLLMParticipants,
  isMultiCharacterChat,
  isGroupChat,
  isWhisperableChat,
  isAllLLMChat,
  loneCharacterHasAnswered,
} from './utils';
export { seatlessOperatorRoundAnswered } from './operator-round';

// Turn order computation (display-only)
export {
  computePredictedTurnOrder,
} from './turn-order';
export type {
  TurnOrderEntry,
  TurnOrderStatus,
} from './turn-order';

// All-LLM pause logic
export {
  INITIAL_PAUSE_INTERVAL,
  getNextPauseInterval,
  shouldPauseForAllLLM,
  getCurrentPauseThreshold,
  getNextPauseThreshold,
  getTurnsUntilNextPause,
} from './all-llm-pause';
