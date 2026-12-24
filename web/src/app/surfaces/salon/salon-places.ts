/**
 * The places in the Salon filled from other folders, by name: the inputs each
 * piece is given, and the dialogs opened by name. What fills them is in
 * `salon-pieces.ts`, which the view provides as {@link SALON_LOADERS}. The two
 * are apart because every piece reads the session, and the session opens the
 * dialogs: naming their files here would close a circle of imports.
 */

import { InjectionToken, type Type } from '@angular/core';

export type Loader = () => Promise<Type<unknown>>;

/** The pieces, and the inputs each one's component is given. */
export interface SalonPieceInputs {
  /** The participants sidebar (`ChatSidebar`). */
  sidebar: Record<string, never>;
  /** The opening's narration, pinned above the transcript or docked in it (`GreenRoomPanel`). */
  'green-room': { room: import('@/lib/ui/salon/green-room').GreenRoomState };
  /** Whose voice the composer takes, when the operator plays several (`SpeakerSelector`). */
  'speaker-selector': Record<string, never>;
  /** The portrait beside the composer, with the established-fact toggle (`SpeakingAsAvatar`). */
  'speaking-as': { factArmed: boolean; disabled: boolean; toggleFact: () => void };
  /** In place of the composer, in an autonomous room (`AutonomousRoomComposerNotice`). */
  'autonomous-notice': Record<string, never>;
  /** In place of the composer, where the operator plays nobody (`SeatlessComposerNotice`). */
  'seatless-notice': Record<string, never>;
  /** The raised hand's chip (`RaisedHandChip`). */
  'raised-hand': Record<string, never>;
  /** A run of folded Staff announcements (`AnnouncementGroup`). */
  'announcement-group': { messages: import('@/lib/ui/salon/types').Message[] };
  /** The bar at the head of an open Staff announcement (`AnnouncementBarContents`). */
  'announcement-bar': { message: import('@/lib/ui/salon/types').Message };
  /** A turn carried by hand to another client (`CourierBubble`). */
  courier: { message: import('@/lib/ui/salon/types').Message; characterName: string };
  /** The chips of a flagged line (`DangerFlagBadge`). */
  'danger-flags': { message: import('@/lib/ui/salon/types').Message };
  /** The notes waiting on a seat's next turn (`PendingInformChips`). */
  'pending-informs': Record<string, never>;
  /** The Storyteller's round (`StorytellerBoard`). */
  'storyteller-board': Record<string, never>;
  /** The rolls Pascal holds for the operator's word, in a dialog (`CustomToolInterventionDialog`). */
  'held-rolls': Record<string, never>;
  /** The Concierge's state in the header (`ConciergeMark`'s tooltip and badge). */
  'concierge-badge': Record<string, never>;
  /** A tool call's result, alone or folded into a line (`ToolMessage`). */
  'tool-message': { message: import('@/lib/ui/salon/types').Message; embedded: boolean };
  /** The calls of a reply still arriving (`PendingToolCalls`). */
  'pending-tool-calls': { calls: import('@/lib/ui/salon/stream-helpers').PendingToolCall[]; beforeProse: boolean };
  /** What an answerer or a researcher is doing while the chat waits (`AgentRunLog`): `strip` above the composer, unless said. */
  'agent-run-log': { variant?: 'strip' | 'inline' };
  /** The dice in the composer's gutter (`RngDropdown`). */
  dice: { disabled: boolean; chosen: () => void };
  /** The wand that opens Pascal's custom tools, where the chat has any (`CustomToolsButton`). */
  'custom-tools-button': { disabled: boolean; chosen: () => void };
  /** The LLM inspector (`LLMInspectorPanel`). */
  'llm-inspector': Record<string, never>;
  /** The buttons a line has for its request logs, and for closing or dismissing the scene there (`MessageActionBar`, `scene-close/`). */
  'line-actions': { message: import('@/lib/ui/salon/types').Message };
  /** The dividers of the scenes closed before or after a line (`SceneCloseDivider`). */
  'scene-dividers': { message: import('@/lib/ui/salon/types').Message; place: 'before' | 'after' };
  /** The toolbar's LLM Inspector toggle. */
  'inspector-toggle': Record<string, never>;
  /** The toolbar's Participants button, in a narrow chat. */
  'participants-toggle': Record<string, never>;
  /** The chat's totals in the toolbar (`ChatCostSummary`). */
  'cost-summary': Record<string, never>;
  /** The formatting toolbar over the composer in composition mode (`qt-formatting-toolbar`). */
  'formatting-toolbar': { disabled: boolean; editor: import('lexical').LexicalEditor | null; source: HTMLTextAreaElement | null };
}

export type SalonPiece = keyof SalonPieceInputs;

/** The dialogs the Salon opens by name. */
export type SalonDialogId =
  | 'chat-project'
  | 'rename'
  | 'gallery'
  | 'merge'
  | 'search-replace'
  | 'scene-close'
  | 'add-character'
  | 'bulk-replace'
  | 'all-llm-pause'
  | 'select-llm-profile'
  | 'impersonation-voice'
  | 'disguise' // opened with { participantId }
  | 'insert-announcement'
  | 'compose-mail'
  | 'inform'
  | 'whisper'
  | 'tool-settings'
  | 'run-tool'
  | 'custom-tool'
  | 'state-editor'
  | 'document-picker'
  | 'file-conflict';

/** What fills every place and every dialog. */
export interface SalonLoaders {
  readonly pieces: Readonly<Record<SalonPiece, Loader>>;
  readonly dialogs: Readonly<Record<SalonDialogId, Loader>>;
}

/** The view provides it, from `salon-pieces.ts`; a spec that draws a part of the Salon by itself has the stand-ins of `testing.ts`. */
export const SALON_LOADERS = new InjectionToken<SalonLoaders>('qt salon loaders');
