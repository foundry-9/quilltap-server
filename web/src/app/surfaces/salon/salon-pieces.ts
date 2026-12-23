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
    'insert-announcement': () => import('../salon-staff/insert-announcement-dialog').then((m) => m.InsertAnnouncementDialog),
    'compose-mail': () => import('../salon-staff/compose-mail-dialog').then((m) => m.ComposeMailDialog),
    inform: () => import('../salon-staff/inform-dialog').then((m) => m.InformDialog),
    whisper: () => import('../salon-staff/whisper-dialog').then((m) => m.WhisperDialog),
    'document-picker': () => import('../document/salon-pieces').then((m) => m.SalonDocumentPicker),
    'file-conflict': () => import('../document/salon-pieces').then((m) => m.SalonFileConflict),
  },
};
