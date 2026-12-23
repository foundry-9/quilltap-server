/**
 * What other lanes draw inside the Salon (5.0 port, spec 3 §4.4: L3 owns each
 * slot, the lane named in `salon-places.ts` owns the piece). **A lane adds its
 * row to `pieces` or `dialogs`**; nothing else here changes. Only the view
 * imports this file.
 *
 * A piece is a standalone component. It reads the chat, the streams, the
 * composer and the room from `inject(SalonSession)`, and takes the inputs its
 * slot names. A dialog is a component with no inputs: it reads what it was
 * opened with from `inject(SalonDialogRef)` and closes itself there.
 */

import type { SalonLoaders } from './salon-places';

export const SALON_PIECES: SalonLoaders = {
  pieces: {
    // L4
    sidebar: () => import('../salon-room/chat-sidebar').then((m) => m.ChatSidebar),
    'participants-toggle': () => import('../salon-room/participants-toggle').then((m) => m.ParticipantsToggle),
    'green-room': () => import('../salon-room/green-room-panel').then((m) => m.GreenRoomPanel),
    'speaker-selector': () => import('../salon-room/speaker-selector').then((m) => m.SpeakerSelector),
    'speaking-as': () => import('../salon-room/speaking-as-avatar').then((m) => m.SpeakingAsAvatar),
    'raised-hand': () => import('../salon-room/raised-hand-chip').then((m) => m.RaisedHandChip),
    'autonomous-notice': () => import('../salon-room/autonomous-notice').then((m) => m.AutonomousNotice),
    'seatless-notice': () => import('../salon-room/seatless-notice').then((m) => m.SeatlessNotice),
    'tool-message': () => import('../salon-tools/salon-tool-message').then((m) => m.SalonToolMessage),
    'pending-tool-calls': () => import('../salon-tools/pending-tool-calls').then((m) => m.PendingToolCalls),
    'agent-run-log': () => import('../salon-tools/salon-agent-run-log').then((m) => m.SalonAgentRunLog),
    dice: () => import('../salon-tools/dice').then((m) => m.SalonDice),
    'custom-tools-button': () => import('../salon-tools/custom-tools-button').then((m) => m.CustomToolsButton),
    'announcement-group': () => import('../salon-staff/announcement-group').then((m) => m.AnnouncementGroup),
    'announcement-bar': () => import('../salon-staff/announcement-bar').then((m) => m.AnnouncementBar),
    courier: () => import('../salon-staff/courier-bubble').then((m) => m.CourierBubble),
    'danger-flags': () => import('../salon-staff/danger-flag-badges').then((m) => m.DangerFlagBadges),
    'pending-informs': () => import('../salon-staff/pending-inform-chips').then((m) => m.PendingInformChips),
    'storyteller-board': () => import('../salon-staff/storyteller-board').then((m) => m.StorytellerBoard),
    'concierge-badge': () => import('../salon-staff/concierge-badge').then((m) => m.ConciergeBadge),
    'held-rolls': () => import('../salon-staff/held-rolls').then((m) => m.HeldRolls),
    'formatting-toolbar': () => import('../document/salon-pieces').then((m) => m.SalonFormattingToolbar),
  },
  dialogs: {
    disguise: () => import('./change-of-face').then((m) => m.SalonChangeOfFace),
    // L4
    'add-character': () => import('../salon-room/add-character-dialog').then((m) => m.AddCharacterDialog),
    'bulk-replace': () => import('../salon-room/bulk-replace-dialog').then((m) => m.BulkReplaceDialog),
    'all-llm-pause': () => import('../salon-room/all-llm-pause-dialog').then((m) => m.AllLlmPauseDialog),
    'select-llm-profile': () => import('../salon-room/select-llm-profile-dialog').then((m) => m.SelectLlmProfileDialog),
    'impersonation-voice': () => import('../salon-room/voice-dialog').then((m) => m.ImpersonationVoiceDialog),
    'tool-settings': () => import('../salon-tools/chat-tool-settings').then((m) => m.ChatToolSettings),
    'run-tool': () => import('../salon-tools/run-tool-dialog').then((m) => m.RunToolDialog),
    'custom-tool': () => import('../salon-tools/custom-tool-run-dialog').then((m) => m.CustomToolRunDialog),
    'state-editor': () => import('../salon-tools/salon-state-editor').then((m) => m.SalonStateEditor),
    'insert-announcement': () => import('../salon-staff/insert-announcement-dialog').then((m) => m.InsertAnnouncementDialog),
    'compose-mail': () => import('../salon-staff/compose-mail-dialog').then((m) => m.ComposeMailDialog),
    inform: () => import('../salon-staff/inform-dialog').then((m) => m.InformDialog),
    whisper: () => import('../salon-staff/whisper-dialog').then((m) => m.WhisperDialog),
    'document-picker': () => import('../document/salon-pieces').then((m) => m.SalonDocumentPicker),
    'file-conflict': () => import('../document/salon-pieces').then((m) => m.SalonFileConflict),
  },
};
