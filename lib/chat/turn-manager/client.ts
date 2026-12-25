/**
 * The turn manager as a browser takes it: the barrel (`./index`) without what
 * reads the database or writes the server's log. The Salon asks it whose turn
 * it is to show; the server decides.
 *
 * @module lib/chat/turn-manager/client
 */

export type { ParticipantData, TurnSelectionResult, TurnState } from './types';
export { calculateTurnStateFromHistory, createInitialTurnState } from './state';
export { selectNextSpeaker } from './selection';
export { computeSkipEligibility, qualifiesForTurnSkipping } from './skip-signal';
export { addToQueue, nudgeParticipant, parseTurnQueue, removeFromQueue } from './queue';
export { computePredictedTurnOrder, type TurnOrderEntry, type TurnOrderStatus } from './turn-order';
export { getNextPauseThreshold } from './all-llm-pause';
export * from './utils';
