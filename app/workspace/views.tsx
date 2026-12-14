'use client'

/**
 * `WORKSPACE_VIEWS`: the view each workspace tab kind renders.
 *
 * `app/workspace/page.tsx` hands this map to `WorkspaceHost` through
 * `WorkspaceViewsProvider`, and `TabView` draws `WORKSPACE_VIEWS[tab.kind](tab)`
 * (refactor-4-17-layering.md §5.8). The map is a `WorkspaceViewMap`, a mapped
 * type over `TabKind`: to add a kind, add it to `TabKind` (and `TAB_KINDS`) in
 * `lib/workspace/types.ts`; this file then fails to compile until the kind has
 * a view here.
 *
 * @module app/workspace/views
 */

import type {
  SalonTabPayload,
  SettingsTabPayload,
  ProsperoTabPayload,
  ScriptoriumTabPayload,
  AuroraTabPayload,
  TerminalTabPayload,
  DocumentTabPayload,
  DocumentStandaloneTabPayload,
  WardrobeTabPayload,
  InventoryTabPayload,
  AtlasTabPayload,
  CharacterTabPayload,
  CustomToolsTabPayload,
  ThemeEditorTabPayload,
} from '@/lib/workspace/types'
import type { WorkspaceViewMap } from '@/components/workspace/view-map'
import { HomeViewContainer } from '@/components/homepage/HomeViewContainer'
import { SalonView } from '@/app/salon/[id]/SalonView'
import { SalonListView } from '@/app/salon/SalonListView'
import { AuroraView } from '@/app/aurora/AuroraView'
import { ProsperoView } from '@/app/prospero/ProsperoView'
import { ScriptoriumView } from '@/app/scriptorium/ScriptoriumView'
import { SettingsView } from '@/app/settings/SettingsView'
import { FilesView } from '@/app/files/FilesView'
import { PhotosView } from '@/app/photos/PhotosView'
import { ScenariosView } from '@/app/scenarios/ScenariosView'
import { TerminalView, DocumentView } from '@/components/workspace/TerminalDocumentViews'
import { BrahmaConsoleView } from '@/components/brahma-console/BrahmaConsoleView'
import { WardrobeView } from '@/components/wardrobe/wardrobe-control-dialog'
import { InventoryView } from '@/components/inventory/inventory-control-dialog'
import { AtlasView } from '@/components/atlas/atlas-control-dialog'
import { ProfileView } from '@/app/profile/ProfileView'
import { AboutView } from '@/app/about/AboutView'
import { GenerateImageView } from '@/app/generate-image/GenerateImageView'
import { StandaloneDocumentView } from '@/components/workspace/StandaloneDocumentView'
import { NewCharacterView } from '@/app/aurora/new/NewCharacterView'
import { CharacterPage } from '@/app/aurora/[id]/CharacterPage'
import { isCharacterPageSection, resolveCharacterPageAnchor } from '@/lib/characters/page-sections'
import { useCloseSelfTab } from '@/components/workspace/useCloseSelfTab'
import { SettingsWizardView } from '@/app/settings/wizard/SettingsWizardView'
import { CustomToolsView } from '@/app/custom-tools/CustomToolsView'
import { SearchReplaceView } from '@/app/search-replace/SearchReplaceView'
import { ThemeEditorView } from '@/app/calliope/ThemeEditorView'
import { SpecimenGalleryView } from '@/app/calliope/specimens/SpecimenGalleryView'

/**
 * The character page as a workspace tab. Its "back" action closes the tab
 * (returning focus to the kept-alive tab it was opened from) rather than
 * navigating, keeping the workspace mounted.
 */
function CharacterTab({ characterId, section, anchor }: { characterId: string; section?: string; anchor?: string }) {
  const closeSelf = useCloseSelfTab()
  return (
    <CharacterPage
      characterId={characterId}
      initialSection={isCharacterPageSection(section) ? section : undefined}
      initialAnchor={resolveCharacterPageAnchor(anchor)}
      onBack={() => { closeSelf() }}
    />
  )
}

export const WORKSPACE_VIEWS: WorkspaceViewMap = {
  home: () => <HomeViewContainer />,
  salon: (tab) => <SalonView chatId={(tab.payload as SalonTabPayload).chatId} />,
  'salon-list': () => <SalonListView />,
  aurora: (tab) => <AuroraView initialGroupId={(tab.payload as AuroraTabPayload | undefined)?.groupId} />,
  prospero: (tab) => <ProsperoView initialProjectId={(tab.payload as ProsperoTabPayload | undefined)?.projectId} />,
  scriptorium: (tab) => <ScriptoriumView initialStoreId={(tab.payload as ScriptoriumTabPayload | undefined)?.storeId} />,
  settings: (tab) => {
    const payload = (tab.payload as SettingsTabPayload | undefined) ?? {}
    return (
      <SettingsView
        group={payload.group}
        tab={payload.tab}
        section={payload.section}
        persona={payload.persona}
        q={payload.q}
        provider={payload.provider}
        kind={payload.kind}
      />
    )
  },
  files: () => <FilesView />,
  photos: () => <PhotosView />,
  scenarios: () => <ScenariosView />,
  terminal: (tab) => <TerminalView chatId={(tab.payload as TerminalTabPayload).chatId} />,
  document: (tab) => {
    const payload = tab.payload as DocumentTabPayload
    return <DocumentView chatId={payload.chatId} chatDocumentId={payload.chatDocumentId} />
  },
  brahma: () => <BrahmaConsoleView />,
  wardrobe: (tab) => <WardrobeView characterId={(tab.payload as WardrobeTabPayload | undefined)?.characterId} />,
  inventory: (tab) => {
    const payload = tab.payload as InventoryTabPayload | undefined
    return <InventoryView characterId={payload?.characterId} projectId={payload?.projectId} />
  },
  atlas: (tab) => {
    const payload = tab.payload as AtlasTabPayload | undefined
    return <AtlasView characterId={payload?.characterId} projectId={payload?.projectId} />
  },
  profile: () => <ProfileView />,
  about: () => <AboutView />,
  'generate-image': () => <GenerateImageView />,
  'document-standalone': (tab) => <StandaloneDocumentView payload={tab.payload as DocumentStandaloneTabPayload} />,
  'character-new': () => <NewCharacterView />,
  character: (tab) => {
    const payload = tab.payload as CharacterTabPayload
    return <CharacterTab characterId={payload.characterId} section={payload.section} anchor={payload.anchor} />
  },
  'settings-wizard': () => <SettingsWizardView />,
  'custom-tools': (tab) => <CustomToolsView payload={tab.payload as CustomToolsTabPayload | undefined} />,
  'theme-editor': (tab) => <ThemeEditorView payload={tab.payload as ThemeEditorTabPayload | undefined} />,
  'theme-specimens': () => <SpecimenGalleryView />,
  'search-replace': () => <SearchReplaceView />,
}
