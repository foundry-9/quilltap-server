/**
 * Turn Manager Types
 *
 * Type definitions for multi-character chat turn management.
 */

import type { ChatParticipantBase, MessageEvent } from '@/lib/schemas/types';
import type { DiagramStyle } from '@/lib/markdown/diagrams';

/**
 * Turn state tracking for multi-character chat sessions. This state is
 * session-only (the app keeps it in memory; it is never stored). On page
 * reload, it's recalculated from message history.
 */
export interface TurnState {
  /** Participants who have spoken since the user last spoke */
  spokenSinceUserTurn: string[]; // participantId[]

  /** The participant whose turn it is (null = user's turn) */
  currentTurnParticipantId: string | null;

  /** Manually queued participants (in order, first = next) */
  queue: string[]; // participantId[]

  /** Last speaker (cannot speak again unless nudged/queued, except if only character) */
  lastSpeakerId: string | null;

  /**
   * The rotation drawn for the current cycle: the participants who have yet to
   * speak, in the order they will. Sourced from `chat.cycleOrderParticipantIds`,
   * drawn and persisted by `resolveCycleOrder` (`cycle-order.ts`), and struck
   * from as each seat speaks. Empty means "no rotation on file" — selection
   * falls back to picking one at a time.
   */
  cycleOrder: string[]; // participantId[]
}

/**
 * Result of turn selection algorithm
 */
export interface TurnSelectionResult {
  /** The selected participant ID, or null if it's the user's turn */
  nextSpeakerId: string | null;

  /** Reason for the selection (for debugging) */
  reason: 'queue' | 'cycle_order' | 'weighted_selection' | 'only_character' | 'user_turn' | 'cycle_complete';

  /** Whether the cycle is complete (all characters have spoken) */
  cycleComplete: boolean;

  /** Debug info about the selection process */
  debug?: {
    eligibleSpeakers: string[];
    weights: Record<string, number>;
    randomValue?: number;
    /** True when this selection started a new cycle in an all-LLM chat */
    allLLMNewCycle?: boolean;
  };
}

/**
 * Options for calculating initial turn state from message history.
 *
 * Note: `spokenSinceUserTurn` (renamed conceptually to "spoken this cycle") is
 * sourced from the chat row's persisted `spokenThisCycleParticipantIds` field,
 * not from message walking. USER and ASSISTANT messages count symmetrically
 * for `lastSpeakerId` — user-controlled characters take turns in the rotation
 * via the user typing as them.
 */
export interface CalculateTurnStateOptions {
  /** All messages in the chat (or recent subset) */
  messages: MessageEvent[];

  /** All active participants in the chat */
  participants: ChatParticipantBase[];

  /** User's participant ID (user-controlled character participant, if exists) */
  userParticipantId: string | null;

  /**
   * Persisted JSON-encoded list of participantIds that have spoken in the
   * current rotation cycle. Comes from `chat.spokenThisCycleParticipantIds`.
   * Defaults to `'[]'` when omitted (fresh cycle).
   */
  spokenThisCycleParticipantIds?: string;

  /**
   * Persisted JSON-encoded rotation for the current cycle — who has yet to
   * speak, in order. Comes from `chat.cycleOrderParticipantIds`. Defaults to
   * `'[]'` when omitted, which selection reads as "draw one".
   */
  cycleOrderParticipantIds?: string;

  /**
   * Persisted JSON-encoded queue — who the operator asked to speak next, in
   * order. Comes from `chat.turnQueue`. Omitted by a reader that takes the
   * queue itself or must not follow it.
   */
  turnQueue?: string;
}

/**
 * A chat participant as the Salon holds it: the seat, its character and its
 * connection profile. Read by the turn order and by the participant cards.
 */
export interface ParticipantData {
  id: string;
  type: 'CHARACTER';
  controlledBy?: 'llm' | 'user';
  displayOrder: number;
  isActive: boolean;
  /** Four-state participation status: active, silent, absent, removed */
  status?: 'active' | 'silent' | 'absent' | 'removed';
  character?: {
    id: string;
    name: string;
    title?: string | null;
    avatarUrl?: string | null;
    /** Set when the character is archived — seat is absent until rehydration. */
    archivedAt?: string | null;
    talkativeness: number;
    /** How this character's diagrams look in the Salon (absent = hand-drawn). */
    diagramStyle?: DiagramStyle;
    defaultImage?: {
      id: string;
      filepath: string;
      url?: string;
    } | null;
    systemPrompts?: Array<{
      id: string;
      name: string;
      isDefault?: boolean;
    }>;
  } | null;
  connectionProfile?: {
    id: string;
    name: string;
    provider?: string;
    modelName?: string;
  } | null;
  /** Selected named system prompt from the character's systemPrompts[] array */
  selectedSystemPromptId?: string | null;
  /** Ids of the character's subprompts in play for this chat */
  selectedSubpromptIds?: string[];
}
