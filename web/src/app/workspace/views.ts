/**
 * `WORKSPACE_VIEWS`: the view each workspace tab kind draws, loaded by kind.
 * The counterpart of React's `WORKSPACE_VIEWS` (`app/workspace/views.tsx`).
 *
 * `qt-tab-view` loads `WORKSPACE_VIEWS[tab.kind]` the first time a tab of that
 * kind comes to the front and keeps the component alive after. **A lane adds
 * its row here**: `kind: () => import('…').then((m) => m.TheView)`. The view
 * is a standalone component with no inputs; it reads its tab (and so its
 * payload) from `inject(WorkspaceTabRef).tab()`.
 *
 * A kind with no row draws `qt-not-ported-pane`, which names the kind and
 * says it is not ported (spec 2 §5.5). That pane is deleted at cutover (C3),
 * when this map becomes a full `Record<TabKind, …>` and a missing kind stops
 * compiling.
 */

import type { Type } from '@angular/core';

import type { TabKind } from '@/lib/workspace/types';

/** Loads a tab kind's view: a dynamic import, so each surface is its own chunk. */
export type WorkspaceViewLoader = () => Promise<Type<unknown>>;

/** One loader per ported tab kind. */
export type WorkspaceViewMap = Partial<Record<TabKind, WorkspaceViewLoader>>;

export const WORKSPACE_VIEWS: WorkspaceViewMap = {
  home: () => import('../surfaces/home/home-tab').then((m) => m.HomeTab),
  salon: () => import('../surfaces/salon/view').then((m) => m.SalonView),
  'salon-list': () => import('../surfaces/salon-list/salon-list-view').then((m) => m.SalonListView),
  'generate-image': () => import('../surfaces/generate-image/generate-image-view').then((m) => m.GenerateImageView),
  brahma: () => import('../surfaces/brahma/brahma-console-view').then((m) => m.BrahmaConsoleView),
  terminal: () => import('../surfaces/terminal/terminal-view').then((m) => m.TerminalView),
  atlas: () => import('../surfaces/atlas/atlas-control-dialog').then((m) => m.AtlasView),
  inventory: () => import('../surfaces/inventory/inventory-control-dialog').then((m) => m.InventoryView),
  'custom-tools': () => import('../surfaces/custom-tools/custom-tools-view').then((m) => m.CustomToolsView),
  'theme-editor': () => import('../surfaces/theme-editor/theme-editor-view').then((m) => m.ThemeEditorView),
  'theme-specimens': () => import('../surfaces/theme-specimens/specimen-gallery-view').then((m) => m.SpecimenGalleryView),
  wardrobe: () => import('../surfaces/wardrobe/wardrobe-control-dialog').then((m) => m.WardrobeView),
  'search-replace': () => import('../surfaces/search-replace/search-replace-view').then((m) => m.SearchReplaceView),
  profile: () => import('../surfaces/profile/profile-view').then((m) => m.ProfileView),
  about: () => import('../surfaces/about/about-view').then((m) => m.AboutView),
  settings: () => import('../surfaces/settings/settings-view').then((m) => m.SettingsView),
  'settings-wizard': () => import('../surfaces/settings-wizard/settings-wizard-view').then((m) => m.SettingsWizardView),
  files: () => import('../surfaces/files/files-view').then((m) => m.FilesView),
  photos: () => import('../surfaces/photos/photos-view').then((m) => m.PhotosView),
  document: () => import('../surfaces/document/document-view').then((m) => m.DocumentView),
  'document-standalone': () =>
    import('../surfaces/document-standalone/standalone-document-view').then((m) => m.StandaloneDocumentView),
  prospero: () => import('../surfaces/prospero/prospero-view').then((m) => m.ProsperoView),
  aurora: () => import('../surfaces/aurora/aurora-view').then((m) => m.AuroraView),
  scriptorium: () => import('../surfaces/scriptorium/scriptorium-view').then((m) => m.ScriptoriumView),
  scenarios: () => import('../surfaces/scenarios/scenarios-view').then((m) => m.ScenariosView),
  'character-new': () => import('../surfaces/character-new/new-character-view').then((m) => m.NewCharacterView),
  character: () => import('../surfaces/character/character-tab-view').then((m) => m.CharacterTabView),
};
