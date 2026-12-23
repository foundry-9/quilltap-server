/**
 * What other lanes draw inside the Salon (5.0 port, spec 3 §4.4: L3 owns each
 * slot, the lane named owns the piece). **A lane adds its row to
 * {@link SALON_PIECES} or {@link SALON_DIALOGS}**; nothing else here changes.
 *
 * A piece is a standalone component. It reads the chat, the streams, the
 * composer and the room from `inject(SalonSession)`, and takes the inputs its
 * slot names. A dialog is a component with no inputs: it reads what it was
 * opened with from `inject(SalonDialogRef)` and closes itself there.
 */

import type { Type } from '@angular/core';

type Loader = () => Promise<Type<unknown>>;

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
  /** L5: the Concierge's state in the header (`ConciergeMark`'s tooltip and badge). */
  'concierge-badge': Record<string, never>;
  /** L6: a tool call's result, alone or folded into a line (`ToolMessage`). */
  'tool-message': { message: import('@/lib/ui/salon/types').Message; embedded: boolean };
  /** L6: the calls of a reply still arriving (`PendingToolCalls`). */
  'pending-tool-calls': { calls: import('@/lib/ui/salon/stream-helpers').PendingToolCall[]; beforeProse: boolean };
  /** L6: what an answerer or a researcher is doing while the chat waits (`AgentRunLog`). */
  'agent-run-log': Record<string, never>;
  /** L6: the dice in the composer's gutter (`RngDropdown`). */
  dice: { disabled: boolean };
  /** L6: the wand that opens Pascal's custom tools, where the chat has any (`CustomToolsButton`). */
  'custom-tools-button': { disabled: boolean };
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
  'formatting-toolbar': { disabled: boolean };
}

export type SalonPiece = keyof SalonPieceInputs;

export const SALON_PIECES: Partial<Record<SalonPiece, Loader>> = {};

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

export const SALON_DIALOGS: Partial<Record<SalonDialogId, Loader>> = {
  disguise: () => import('./change-of-face').then((m) => m.SalonChangeOfFace),
};
