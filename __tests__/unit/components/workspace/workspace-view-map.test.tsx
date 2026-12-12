/**
 * The workspace view map (refactor-4-17-layering.md §5.8).
 *
 * `TabView` draws `views[tab.kind](tab)` from the `WorkspaceViewsProvider`
 * around it; `app/workspace/views.tsx` builds the map the workspace page hands
 * in. The mapped type already refuses a kind without a view; this checks the
 * keys at run time against `TAB_KINDS`, and that each kind reaches its view,
 * with the payload fields it carries, through the provider. The views are
 * stubs that record their props.
 */

import { screen } from '@testing-library/react'
import { WORKSPACE_VIEWS } from '@/app/workspace/views'
import { TabView } from '@/components/workspace/TabView'
import { WorkspaceViewsProvider, type WorkspaceViewMap } from '@/components/workspace/view-map'
import { TabToolbarRegistryProvider } from '@/components/workspace/tab-toolbar'
import { TAB_KINDS, type TabKind, type WorkspaceTab } from '@/lib/workspace/types'
import { renderWithQuery } from '../../../helpers/renderWithQuery'

function mockViewModule(...names: string[]) {
  const { createElement } = jest.requireActual<typeof import('react')>('react')
  return Object.fromEntries(
    names.map((name) => [
      name,
      (props: Record<string, unknown>) =>
        createElement('div', { 'data-testid': `view:${name}`, 'data-props': JSON.stringify(props) }),
    ])
  )
}

jest.mock('@/components/homepage/HomeViewContainer', () => mockViewModule('HomeViewContainer'))
jest.mock('@/app/salon/[id]/SalonView', () => mockViewModule('SalonView'))
jest.mock('@/app/salon/SalonListView', () => mockViewModule('SalonListView'))
jest.mock('@/app/aurora/AuroraView', () => mockViewModule('AuroraView'))
jest.mock('@/app/prospero/ProsperoView', () => mockViewModule('ProsperoView'))
jest.mock('@/app/scriptorium/ScriptoriumView', () => mockViewModule('ScriptoriumView'))
jest.mock('@/app/settings/SettingsView', () => mockViewModule('SettingsView'))
jest.mock('@/app/files/FilesView', () => mockViewModule('FilesView'))
jest.mock('@/app/photos/PhotosView', () => mockViewModule('PhotosView'))
jest.mock('@/app/scenarios/ScenariosView', () => mockViewModule('ScenariosView'))
jest.mock('@/components/workspace/TerminalDocumentViews', () => mockViewModule('TerminalView', 'DocumentView'))
jest.mock('@/components/brahma-console/BrahmaConsoleView', () => mockViewModule('BrahmaConsoleView'))
jest.mock('@/components/wardrobe/wardrobe-control-dialog', () => mockViewModule('WardrobeView'))
jest.mock('@/components/inventory/inventory-control-dialog', () => mockViewModule('InventoryView'))
jest.mock('@/components/atlas/atlas-control-dialog', () => mockViewModule('AtlasView'))
jest.mock('@/app/profile/ProfileView', () => mockViewModule('ProfileView'))
jest.mock('@/app/about/AboutView', () => mockViewModule('AboutView'))
jest.mock('@/app/generate-image/GenerateImageView', () => mockViewModule('GenerateImageView'))
jest.mock('@/components/workspace/StandaloneDocumentView', () => mockViewModule('StandaloneDocumentView'))
jest.mock('@/app/aurora/new/NewCharacterView', () => mockViewModule('NewCharacterView'))
jest.mock('@/app/aurora/[id]/CharacterPage', () => mockViewModule('CharacterPage'))
jest.mock('@/app/settings/wizard/SettingsWizardView', () => mockViewModule('SettingsWizardView'))
jest.mock('@/app/custom-tools/CustomToolsView', () => mockViewModule('CustomToolsView'))
jest.mock('@/app/search-replace/SearchReplaceView', () => mockViewModule('SearchReplaceView'))
jest.mock('@/app/calliope/ThemeEditorView', () => mockViewModule('ThemeEditorView'))
jest.mock('@/app/calliope/specimens/SpecimenGalleryView', () => mockViewModule('SpecimenGalleryView'))

/** Each kind's view, and a payload that exercises the fields it passes on. */
const CASES: Record<TabKind, { view: string; payload?: unknown; props: Record<string, unknown> }> = {
  home: { view: 'HomeViewContainer', props: {} },
  salon: { view: 'SalonView', payload: { chatId: 'chat-1' }, props: { chatId: 'chat-1' } },
  'salon-list': { view: 'SalonListView', props: {} },
  terminal: { view: 'TerminalView', payload: { chatId: 'chat-1' }, props: { chatId: 'chat-1' } },
  document: {
    view: 'DocumentView',
    payload: { chatId: 'chat-1', chatDocumentId: 'doc-1' },
    props: { chatId: 'chat-1', chatDocumentId: 'doc-1' },
  },
  aurora: { view: 'AuroraView', payload: { groupId: 'g-1' }, props: { initialGroupId: 'g-1' } },
  prospero: { view: 'ProsperoView', payload: { projectId: 'p-1' }, props: { initialProjectId: 'p-1' } },
  scriptorium: { view: 'ScriptoriumView', payload: { storeId: 's-1' }, props: { initialStoreId: 's-1' } },
  settings: {
    view: 'SettingsView',
    payload: { group: 'g', section: 'sec', persona: 'pe', q: 'query', provider: 'pr', kind: 'k' },
    props: { group: 'g', section: 'sec', persona: 'pe', q: 'query', provider: 'pr', kind: 'k' },
  },
  files: { view: 'FilesView', props: {} },
  photos: { view: 'PhotosView', props: {} },
  scenarios: { view: 'ScenariosView', props: {} },
  brahma: { view: 'BrahmaConsoleView', props: {} },
  wardrobe: { view: 'WardrobeView', payload: { characterId: 'c-1' }, props: { characterId: 'c-1' } },
  inventory: {
    view: 'InventoryView',
    payload: { characterId: 'c-1', projectId: 'p-1' },
    props: { characterId: 'c-1', projectId: 'p-1' },
  },
  atlas: {
    view: 'AtlasView',
    payload: { characterId: 'c-1', projectId: 'p-1' },
    props: { characterId: 'c-1', projectId: 'p-1' },
  },
  profile: { view: 'ProfileView', props: {} },
  about: { view: 'AboutView', props: {} },
  'generate-image': { view: 'GenerateImageView', props: {} },
  'document-standalone': {
    view: 'StandaloneDocumentView',
    payload: { docKey: 'k-1', scope: 'general' },
    props: { payload: { docKey: 'k-1', scope: 'general' } },
  },
  'character-new': { view: 'NewCharacterView', props: {} },
  character: {
    view: 'CharacterPage',
    payload: { characterId: 'c-1', section: 'not-a-section' },
    props: { characterId: 'c-1' },
  },
  'settings-wizard': { view: 'SettingsWizardView', props: {} },
  'custom-tools': { view: 'CustomToolsView', payload: { create: true }, props: { payload: { create: true } } },
  'theme-editor': { view: 'ThemeEditorView', payload: { draftId: 'd-1' }, props: { payload: { draftId: 'd-1' } } },
  'theme-specimens': { view: 'SpecimenGalleryView', props: {} },
  'search-replace': { view: 'SearchReplaceView', props: {} },
}

function tabOf(kind: TabKind, payload?: unknown): WorkspaceTab {
  return { id: `tab-${kind}`, kind, payload, title: kind }
}

function renderTab(tab: WorkspaceTab, views: WorkspaceViewMap) {
  return renderWithQuery(
    <WorkspaceViewsProvider views={views}>
      <TabToolbarRegistryProvider>
        <TabView tab={tab} pane="left" active={true} visible={true} />
      </TabToolbarRegistryProvider>
    </WorkspaceViewsProvider>
  )
}

describe('WORKSPACE_VIEWS', () => {
  it('has a view for every TabKind and nothing else', () => {
    expect(Object.keys(WORKSPACE_VIEWS).sort()).toEqual([...TAB_KINDS].sort())
    for (const kind of TAB_KINDS) {
      expect(typeof WORKSPACE_VIEWS[kind]).toBe('function')
    }
  })

  it.each([...TAB_KINDS])('TabView renders the %s view through the provider', (kind) => {
    const { view, payload, props } = CASES[kind]
    renderTab(tabOf(kind, payload), WORKSPACE_VIEWS)
    const el = screen.getByTestId(`view:${view}`)
    expect(JSON.parse(el.getAttribute('data-props') ?? '{}')).toEqual(props)
  })

  it('passes a character tab a known section as its initial section', () => {
    renderTab(tabOf('character', { characterId: 'c-1', section: 'details' }), WORKSPACE_VIEWS)
    const el = screen.getByTestId('view:CharacterPage')
    expect(JSON.parse(el.getAttribute('data-props') ?? '{}')).toEqual({ characterId: 'c-1', initialSection: 'details' })
  })
})

describe('TabView and the views provider', () => {
  it('renders whatever view the provider maps the kind to', () => {
    const views: WorkspaceViewMap = { ...WORKSPACE_VIEWS, about: (tab) => <p>custom {tab.id}</p> }
    renderTab(tabOf('about'), views)
    expect(screen.getByText('custom tab-about')).toBeTruthy()
    expect(screen.queryByTestId('view:AboutView')).toBeNull()
  })

  it('throws when mounted without a provider', () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(() =>
        renderWithQuery(
          <TabToolbarRegistryProvider>
            <TabView tab={tabOf('home')} pane="left" active={true} visible={true} />
          </TabToolbarRegistryProvider>
        )
      ).toThrow(/WorkspaceViewsProvider/)
    } finally {
      quiet.mockRestore()
    }
  })
})
