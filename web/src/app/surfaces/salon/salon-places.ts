/**
 * The places in the Salon other lanes fill, by name: the inputs each piece is
 * given and what a person calls each dialog. What fills them is in
 * `salon-pieces.ts`, which the view provides as {@link SALON_LOADERS}. The two
 * are apart because every piece reads the session, and the session opens the
 * dialogs: naming their files here would close a circle of imports.
 */

import { InjectionToken, inject, type Type } from '@angular/core';

export type Loader = () => Promise<Type<unknown>>;

/** A place in the Salon another lane fills, and the inputs its component is given. */
export interface SalonPieceInputs {
  /** L4: the participants sidebar (`ChatSidebar`). */
  sidebar: Record<string, never>;
  /** L4: the opening's narration, pinned above the transcript or docked in it (`GreenRoomPanel`). */
  'green-room': { room: import('@/lib/ui/salon/green-room').GreenRoomState };
  /** L4: whose voice the composer takes, when the operator plays several (`SpeakerSelector`). */
  'speaker-selector': Record<string, never>;
  /** L4: the portrait beside the composer, with the established-fact toggle (`SpeakingAsAvatar`). */
  'speaking-as': { factArmed: boolean; disabled: boolean; toggleFact: () => void };
  /** L4: in place of the composer, in an autonomous room (`AutonomousRoomComposerNotice`). */
  'autonomous-notice': Record<string, never>;
  /** L4: in place of the composer, where the operator plays nobody (`SeatlessComposerNotice`). */
  'seatless-notice': Record<string, never>;
  /** L4: the raised hand's chip (`RaisedHandChip`). */
  'raised-hand': Record<string, never>;
  /** L5: a run of folded Staff announcements (`AnnouncementGroup`). */
  'announcement-group': { messages: import('@/lib/ui/salon/types').Message[] };
  /** L5: the bar at the head of an open Staff announcement (`AnnouncementBarContents`). */
  'announcement-bar': { message: import('@/lib/ui/salon/types').Message };
  /** L5: a turn carried by hand to another client (`CourierBubble`). */
  courier: { message: import('@/lib/ui/salon/types').Message; characterName: string };
  /** L5: the chips of a flagged line (`DangerFlagBadge`). */
  'danger-flags': { message: import('@/lib/ui/salon/types').Message };
  /** L5: the notes waiting on a seat's next turn (`PendingInformChips`). */
  'pending-informs': Record<string, never>;
  /** L5: the Storyteller's round (`StorytellerBoard`). */
  'storyteller-board': Record<string, never>;
  /** L5: the rolls Pascal holds for the operator's word, in a dialog (`CustomToolInterventionDialog`). */
  'held-rolls': Record<string, never>;
  /** L5: the Concierge's state in the header (`ConciergeMark`'s tooltip and badge). */
  'concierge-badge': Record<string, never>;
  /** L6: a tool call's result, alone or folded into a line (`ToolMessage`). */
  'tool-message': { message: import('@/lib/ui/salon/types').Message; embedded: boolean };
  /** L6: the calls of a reply still arriving (`PendingToolCalls`). */
  'pending-tool-calls': { calls: import('@/lib/ui/salon/stream-helpers').PendingToolCall[]; beforeProse: boolean };
  /** L6: what an answerer or a researcher is doing while the chat waits (`AgentRunLog`): `strip` above the composer, unless said. */
  'agent-run-log': { variant?: 'strip' | 'inline' };
  /** L6: the dice in the composer's gutter (`RngDropdown`). */
  dice: { disabled: boolean; chosen: () => void };
  /** L6: the wand that opens Pascal's custom tools, where the chat has any (`CustomToolsButton`). */
  'custom-tools-button': { disabled: boolean; chosen: () => void };
  /** L7: the LLM inspector (`LLMInspectorPanel`). */
  'llm-inspector': Record<string, never>;
  /** L7: the buttons a line has for its request logs, and for closing or dismissing the scene there (`MessageActionBar`, `scene-close/`). */
  'line-actions': { message: import('@/lib/ui/salon/types').Message };
  /** L7: the dividers of the scenes closed before or after a line (`SceneCloseDivider`). */
  'scene-dividers': { message: import('@/lib/ui/salon/types').Message; place: 'before' | 'after' };
  /** L7: the toolbar's LLM Inspector toggle. */
  'inspector-toggle': Record<string, never>;
  /** L4: the toolbar's Participants button, in a narrow chat. */
  'participants-toggle': Record<string, never>;
  /** L7: the chat's totals in the toolbar (`ChatCostSummary`). */
  'cost-summary': Record<string, never>;
  /** L8: the formatting toolbar over the composer in composition mode (`qt-formatting-toolbar`). */
  'formatting-toolbar': { disabled: boolean; editor: import('lexical').LexicalEditor | null; source: HTMLTextAreaElement | null };
}

export type SalonPiece = keyof SalonPieceInputs;

/** The dialogs of other lanes the Salon opens, with what a person calls each and the lane that owns it. */
export const SALON_DIALOG_NAMES = {
  'chat-project': 'Moving the chat to a project', // L7
  rename: 'Renaming the chat', // L7
  gallery: 'The chat gallery', // L7
  merge: 'Merge In', // L7
  'search-replace': 'Search and replace in a chat', // L7
  'scene-close': 'Closing a scene', // L7
  'add-character': 'Adding a character', // L4
  'bulk-replace': 'Replacing a character', // L4
  'all-llm-pause': "The room's pause", // L4
  'select-llm-profile': 'Choosing a connection profile', // L4
  'impersonation-voice': 'In Their Own Words', // L4
  disguise: 'A Change of Face', // here, over L16's; opened by L4 with { participantId }
  'insert-announcement': 'Insert announcement', // L5
  'compose-mail': 'Posting a letter', // L5
  inform: 'Informing the cast', // L5
  whisper: 'Whispering', // L5
  'tool-settings': 'The Tools dialog', // L6
  'run-tool': 'Run Tool', // L6
  'custom-tool': "Pascal's custom tools", // L6
  'state-editor': "The chat's state", // L6
  'document-picker': 'Opening a document', // L8
  'file-conflict': 'Choosing what to do with a file that is already here', // L8
} as const;

export type SalonDialogId = keyof typeof SALON_DIALOG_NAMES;

/** The pieces and dialogs that have been ported. */
export interface SalonLoaders {
  readonly pieces: Partial<Record<SalonPiece, Loader>>;
  readonly dialogs: Partial<Record<SalonDialogId, Loader>>;
}

/** Nothing is ported where nobody provides it: a spec that draws a part of the Salon by itself. */
export const SALON_LOADERS = new InjectionToken<SalonLoaders>('qt salon loaders', {
  providedIn: 'root',
  factory: () => ({ pieces: {}, dialogs: {} }),
});

/** Whether a piece has been ported: a caller with something else to draw asks. Called in an injection context. */
export function injectPiecePorted(piece: SalonPiece): boolean {
  return piece in inject(SALON_LOADERS).pieces;
}
