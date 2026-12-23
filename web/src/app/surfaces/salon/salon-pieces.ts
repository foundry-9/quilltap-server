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
    'cost-summary': () => import('../salon-keeping/chat-cost-summary').then((m) => m.ChatCostSummary),
    'inspector-toggle': () => import('../salon-keeping/inspector-toggle').then((m) => m.InspectorToggle),
    'llm-inspector': () => import('../salon-keeping/llm-inspector').then((m) => m.LlmInspector),
    'line-actions': () => import('../salon-keeping/line-actions').then((m) => m.LineActions),
    'scene-dividers': () => import('../salon-keeping/scene-dividers').then((m) => m.SceneDividers),
    'formatting-toolbar': () => import('../document/salon-pieces').then((m) => m.SalonFormattingToolbar),
  },
  dialogs: {
    'chat-project': () => import('../salon-keeping/chat-project-dialog').then((m) => m.ChatProjectDialog),
    rename: () => import('../salon-keeping/rename-dialog').then((m) => m.ChatRenameDialog),
    gallery: () => import('../salon-keeping/gallery-dialog').then((m) => m.ChatGalleryDialog),
    merge: () => import('../salon-keeping/merge-dialog').then((m) => m.MergeDialog),
    'search-replace': () => import('../salon-keeping/chat-search-replace').then((m) => m.ChatSearchReplace),
    'scene-close': () => import('../salon-keeping/scene-close-dialog').then((m) => m.SceneCloseDialog),
    disguise: () => import('./change-of-face').then((m) => m.SalonChangeOfFace),
    'document-picker': () => import('../document/salon-pieces').then((m) => m.SalonDocumentPicker),
    'file-conflict': () => import('../document/salon-pieces').then((m) => m.SalonFileConflict),
  },
};
