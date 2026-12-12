/**
 * NewChatForm scenario-layering tests
 *
 * Covers the "layer free text onto a chosen scenario" change:
 * - The free-text editor is now ALWAYS shown (even when a preset is selected).
 * - Selecting a preset preset shows the read-only preview plus the editor and a
 *   "added beneath the scenario above" hint.
 * - Selecting a preset no longer clears the typed free text (`scenario`).
 *
 * Also the rest of the form: Play As, the autonomous toggle, the roleplay
 * template, the Concierge, the Host's scene, and the **More options** fold
 * (four fields shown, the rest folded, the open state remembered, forced open
 * by the autonomous box).
 *
 * Uses global jest (not @jest/globals) so the bare jest.mock factories hoist
 * cleanly. Heavy child components are stubbed; MarkdownLexicalEditor is replaced
 * with a plain textarea that surfaces its aria-label.
 */

import { screen, fireEvent, within, waitFor } from '@testing-library/react'
import React from 'react'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { NewChatForm } from '../NewChatForm'
import { NewChatFormContext, type NewChatFormContextValue } from '../NewChatFormContext'
import { CONCIERGE_STATE_PRESENTATION } from '@/lib/services/dangerous-content/concierge-state-presentation'
import type {
  Character,
  GeneralScenarioOption,
  NewChatFormState,
  NewChatOverrides,
  RoleplayTemplateOption,
  SelectedCharacter,
} from '../types'

// --- Stub heavy / irrelevant children -------------------------------------

// react-markdown is ESM-only; the scenario browser (imported by the form)
// renders previews through it. Nothing here opens the browser.
jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}))

jest.mock('@/components/ui/icon', () => ({
  Icon: () => null,
}))

jest.mock('@/components/markdown-editor/MarkdownLexicalEditor', () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
    ariaLabel,
    remountKey,
  }: {
    value: string
    onChange: (v: string) => void
    ariaLabel?: string
    remountKey?: number
  }) => (
    <textarea
      key={remountKey}
      aria-label={ariaLabel}
      data-remount-key={remountKey}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}))

// The Scenario Builder dialog is loaded lazily via next/dynamic. Mock the
// target module with a trivial stub carrying a button that fires `onUse`, and
// mock next/dynamic to resolve to it synchronously (the real dynamic() awaits
// the import; the mocked module is already in the registry, so there is
// nothing async worth waiting for in a test).
jest.mock('@/components/scenario-builder/ScenarioBuilderDialog', () => ({
  __esModule: true,
  ScenarioBuilderDialog: (props: {
    onUse: (scene: string) => void
    onSaved?: (target: unknown) => void
  }) => (
    <>
      <button type="button" onClick={() => props.onUse('A scene from the Host.')}>
        Use built scene
      </button>
      <button
        type="button"
        onClick={() => props.onSaved?.((globalThis as { __savedTarget?: unknown }).__savedTarget)}
      >
        Saved built scene
      </button>
    </>
  ),
}))

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () =>
    require('@/components/scenario-builder/ScenarioBuilderDialog').ScenarioBuilderDialog,
}))

jest.mock('@/components/image-profiles/ImageProfilePicker', () => ({
  ImageProfilePicker: () => null,
}))

jest.mock('@/components/settings/chat-settings/components/TimestampConfigCard', () => ({
  TimestampConfigCard: () => null,
}))

jest.mock('@/components/wardrobe', () => ({
  OutfitSelector: () => null,
}))

jest.mock('@/components/new-chat/AutonomousRoomCard', () => ({
  AutonomousRoomCard: () => <div data-testid="autonomous-room-card">Invalid cron: five fields wanted</div>,
}))

jest.mock('@/hooks/usePersonaDisplayName', () => ({
  useUserCharacterDisplayName: () => ({
    formatCharacterName: (c: { name?: string } | null | undefined) => c?.name ?? '',
  }),
}))

// --- More options ------------------------------------------------------------

/** Where the form remembers whether **More options** was left open. */
const MORE_OPTIONS_KEY = 'quilltap:new-chat:more-options-open'

// Most suites below exercise fields that live inside **More options** and
// reach them by role, which skips a closed (hidden) fold: start them open.
// The fold's own suite clears this.
beforeEach(() => {
  window.localStorage.setItem(MORE_OPTIONS_KEY, 'true')
})

// --- Fixtures --------------------------------------------------------------

function makeState(overrides: Partial<NewChatFormState> = {}): NewChatFormState {
  return {
    imageProfileId: '',
    conciergeState: 'moderated',
    roleplayTemplateId: null,
    scenario: '',
    scenarioSelection: { kind: 'custom' },
    timestampConfig: null,
    avatarGenerationEnabled: false,
    outfitSelections: [],
    autonomous: {
      enabled: false,
      scheduleCron: '',
      scheduleFreshnessHours: null,
      budgetMaxTurns: null,
      budgetMaxTokens: null,
      budgetMaxWallClockMinutes: null,
      budgetEstimatedSpendCapUSD: null,
      runVisibility: null,
      runDestructiveToolsAllowed: false,
      budgetExcludeCacheHits: true,
    },
    ...overrides,
  }
}

const GENERAL_SCENARIO: GeneralScenarioOption = {
  path: 'Scenarios/foggy-moor.md',
  filename: 'foggy-moor.md',
  name: 'Foggy Moor',
  isDefault: false,
  body: 'A foggy moor at dawn.',
}

/**
 * The form reads everything from the New Chat context. Build one from a shown
 * state and any context fields a test cares about; `setOverrides` and
 * `setSelectedCharacters` are spies whose functional updaters the tests apply.
 */
function makeContext(
  stateOverrides: Partial<NewChatFormState> = {},
  fields: Partial<NewChatFormContextValue> = {},
): NewChatFormContextValue {
  return {
    loading: false,
    creating: false,
    characters: [],
    profiles: [],
    imageProfiles: [],
    userControlledCharacters: [],
    project: null,
    projectScenarios: [],
    generalScenarios: [],
    groupScenarios: [],
    roleplayTemplates: [],
    availableProjects: [],
    selectedProjectId: null,
    setSelectedProjectId: jest.fn(),
    showArchivedScenarios: false,
    setShowArchivedScenarios: jest.fn(),
    refetchScenarioTiers: jest.fn().mockResolvedValue({ general: null, project: null, group: null }),
    defaults: null,
    defaultRoleplayTemplateId: null,
    conciergeDefaultState: 'moderated',
    conciergeOnDuty: true,
    outfitModes: {},
    previousOutfitSummary: null,
    disguiseModes: {},
    previousDisguises: null,
    autonomousSettingsHint: undefined,
    continuationFromChatId: null,
    selectedCharacters: [],
    setSelectedCharacters: jest.fn(),
    state: makeState(stateOverrides),
    overrides: {},
    setOverrides: jest.fn(),
    setAutonomousEnabled: jest.fn(),
    handleCastChanged: jest.fn(),
    hasTypedWork: false,
    handleCreateChat: jest.fn(),
    ...fields,
  }
}

function renderForm(
  stateOverrides: Partial<NewChatFormState> = {},
  fields: Partial<NewChatFormContextValue> = {},
  props: { showSingleCharacterControls?: boolean } = {},
) {
  const value = makeContext(stateOverrides, fields)
  const view = renderWithQuery(
    <NewChatFormContext.Provider value={value}>
      <NewChatForm {...props} />
    </NewChatFormContext.Provider>
  )
  return { setOverrides: value.setOverrides as jest.Mock, value, view }
}

/** Apply every override updater the form handed out, starting from `start`. */
function appliedOverrides(setOverrides: jest.Mock, start: NewChatOverrides = {}): NewChatOverrides {
  return setOverrides.mock.calls.reduce(
    (acc: NewChatOverrides, [u]: [(p: NewChatOverrides) => NewChatOverrides]) => u(acc),
    start,
  )
}

// --- Tests -----------------------------------------------------------------

describe('NewChatForm scenario layering', () => {
  it('shows the "Starting scenario" editor when no preset is selected', () => {
    renderForm()
    expect(screen.getByLabelText('Starting scenario')).toBeInTheDocument()
    expect(screen.queryByLabelText('Additional scenario notes')).not.toBeInTheDocument()
  })

  it('shows the preset preview, append hint, and editor when a preset is selected', () => {
    renderForm(
      { scenarioSelection: { kind: 'general', path: GENERAL_SCENARIO.path } },
      { generalScenarios: [GENERAL_SCENARIO] }
    )
    // Read-only preview of the chosen scenario body
    expect(screen.getByText('A foggy moor at dawn.')).toBeInTheDocument()
    // The append hint
    expect(screen.getByText(/added beneath the scenario above/i)).toBeInTheDocument()
    // The editor is still present, relabelled
    expect(screen.getByLabelText('Additional scenario notes')).toBeInTheDocument()
    expect(screen.queryByLabelText('Starting scenario')).not.toBeInTheDocument()
  })

  it('does NOT clear typed free text when a preset is selected from the dropdown', () => {
    const { setOverrides } = renderForm(
      { scenario: 'typed notes' },
      { generalScenarios: [GENERAL_SCENARIO] }
    )

    // The form carries more than one <select> now (the Concierge picker sits
    // just above), so reach for the scenario dropdown by its own id.
    const select = document.getElementById('new-chat-scenario-select') as HTMLSelectElement
    fireEvent.change(select, { target: { value: `general:${GENERAL_SCENARIO.path}` } })

    // The scenario is one override: the preset is set, and the notes survive.
    expect(setOverrides).toHaveBeenCalledTimes(1)
    const next = appliedOverrides(setOverrides, {
      scenario: { selection: { kind: 'custom' }, notes: 'typed notes' },
    })
    expect(next.scenario).toEqual({
      selection: { kind: 'general', path: GENERAL_SCENARIO.path },
      notes: 'typed notes',
    })
  })
})

// --- "Play As" in-place + autonomous toggle --------------------------------

function makeChar(id: string, name: string, overrides: Partial<Character> = {}): Character {
  return { id, name, ...overrides }
}

function llm(character: Character, connectionProfileId = 'profile-1'): SelectedCharacter {
  return { character, connectionProfileId, controlledBy: 'llm' }
}

function user(character: Character): SelectedCharacter {
  return { character, connectionProfileId: '', controlledBy: 'user' }
}

/**
 * Render with explicit cast + roster and a `setSelectedCharacters` spy so the
 * Play-As updater can be inspected.
 */
function renderPlayAs(
  selectedCharacters: SelectedCharacter[],
  userControlledCharacters: Character[] = [],
  stateOverrides: Partial<NewChatFormState> = {}
) {
  const { value } = renderForm(stateOverrides, { selectedCharacters, userControlledCharacters })
  return { setSelectedCharacters: value.setSelectedCharacters as jest.Mock }
}

/** Apply the functional updater the dropdown handed to setSelectedCharacters. */
function applyUpdater(
  spy: jest.Mock,
  prev: SelectedCharacter[]
): SelectedCharacter[] {
  expect(spy).toHaveBeenCalledTimes(1)
  const updater = spy.mock.calls[0][0] as (p: SelectedCharacter[]) => SelectedCharacter[]
  return updater(prev)
}

const autonomousCheckbox = () =>
  screen.getByRole('checkbox', { name: /Make this an autonomous room/i })

describe('NewChatForm no-player warning', () => {
  const warning = () => screen.queryByTestId('new-chat-no-player-warning')

  it('warns when nobody is set to Play As in an ordinary chat', () => {
    renderPlayAs([llm(makeChar('a', 'Alice'))])
    expect(warning()).toBeInTheDocument()
  })

  it('does not warn once a cast member is set to Play As', () => {
    renderPlayAs([llm(makeChar('a', 'Alice')), user(makeChar('b', 'Bob'))])
    expect(warning()).not.toBeInTheDocument()
  })

  it('does not warn for an autonomous room', () => {
    renderPlayAs([llm(makeChar('a', 'Alice'))], [], {
      autonomous: { ...makeState().autonomous, enabled: true },
    })
    expect(warning()).not.toBeInTheDocument()
  })
})

describe('NewChatForm Play As (in-place)', () => {
  it('lists only cast characters in the dropdown', () => {
    const alice = makeChar('a', 'Alice')
    const bob = makeChar('b', 'Bob', { controlledBy: 'user' })
    // Bob is a default-user character but is NOT in the cast, so he is absent
    // from the dropdown — he would be added via the picker on the left instead.
    renderPlayAs([llm(alice)], [bob])

    const select = screen.getByLabelText('Play As (Optional)')
    const options = within(select).getAllByRole('option').map((o) => o.textContent)
    expect(options).toEqual(['Chat as yourself', 'Alice'])
  })

  it('flips exactly the chosen cast character to user, leaving the rest LLM', () => {
    const alice = makeChar('a', 'Alice')
    const carol = makeChar('c', 'Carol')
    const cast = [llm(alice), llm(carol)]
    const { setSelectedCharacters } = renderPlayAs(cast)

    fireEvent.change(screen.getByLabelText('Play As (Optional)'), {
      target: { value: 'a' },
    })

    const next = applyUpdater(setSelectedCharacters, cast)
    const a = next.find((sc) => sc.character.id === 'a')!
    const c = next.find((sc) => sc.character.id === 'c')!
    expect(a.controlledBy).toBe('user')
    expect(a.connectionProfileId).toBe('')
    expect(c.controlledBy).toBe('llm')
    expect(c.connectionProfileId).toBe('profile-1')
  })

  it('"Chat as yourself" reverts a flipped default-LLM character to llm with no profile', () => {
    // Alice is a default-LLM character currently flipped to user; she is NOT in
    // the default-user roster, so reverting hands her back to the LLM.
    const alice = makeChar('a', 'Alice')
    const cast = [user(alice)]
    const { setSelectedCharacters } = renderPlayAs(cast, [])

    fireEvent.change(screen.getByLabelText('Play As (Optional)'), {
      target: { value: '' },
    })

    const next = applyUpdater(setSelectedCharacters, cast)
    expect(next).toHaveLength(1)
    expect(next[0].controlledBy).toBe('llm')
    expect(next[0].connectionProfileId).toBe('')
  })

  it('"Chat as yourself" reverts a default-user cast member to llm', () => {
    // Bob is a default-user character who was added to the cast from the picker
    // and is currently the persona. Reverting hands him back to the LLM in place
    // (he stays in the cast) rather than being removed.
    const alice = makeChar('a', 'Alice')
    const bob = makeChar('b', 'Bob', { controlledBy: 'user' })
    const cast = [llm(alice), user(bob)]
    const { setSelectedCharacters } = renderPlayAs(cast, [bob])

    fireEvent.change(screen.getByLabelText('Play As (Optional)'), {
      target: { value: '' },
    })

    const next = applyUpdater(setSelectedCharacters, cast)
    expect(next).toHaveLength(2)
    const b = next.find((sc) => sc.character.id === 'b')!
    expect(b.controlledBy).toBe('llm')
    expect(b.connectionProfileId).toBe('')
  })

  it('disables the autonomous toggle and shows the note when a user entry is present', () => {
    const alice = makeChar('a', 'Alice')
    const bob = makeChar('b', 'Bob', { controlledBy: 'user' })
    renderPlayAs([llm(alice), user(bob)], [bob])

    expect(autonomousCheckbox()).toBeDisabled()
    expect(screen.getByText(/revert it to/i)).toBeInTheDocument()
  })

  it('enables the autonomous toggle with only LLM characters', () => {
    const alice = makeChar('a', 'Alice')
    const carol = makeChar('c', 'Carol')
    renderPlayAs([llm(alice), llm(carol)])

    expect(autonomousCheckbox()).not.toBeDisabled()
    expect(screen.queryByText(/revert it to/i)).not.toBeInTheDocument()
  })
})

// --- Roleplay template picker ----------------------------------------------

const TEMPLATES: RoleplayTemplateOption[] = [
  { id: 'tpl-classic', name: 'Classic Roleplay', description: null, isBuiltIn: true },
  { id: 'tpl-house', name: 'House Style', description: null, isBuiltIn: false },
]

function templateSelect() {
  return screen.getByLabelText('Roleplay Template') as HTMLSelectElement
}

describe('NewChatForm roleplay template picker', () => {
  it('is hidden when no templates are available', () => {
    renderForm()
    expect(screen.queryByLabelText('Roleplay Template')).not.toBeInTheDocument()
  })

  it('defaults to the chat default and marks it in the list', () => {
    renderForm(
      { roleplayTemplateId: 'tpl-house' },
      { roleplayTemplates: TEMPLATES, defaultRoleplayTemplateId: 'tpl-house' }
    )

    expect(templateSelect().value).toBe('tpl-house')
    expect(screen.getByRole('option', { name: /House Style \(default\)/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Classic Roleplay (Built-in)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'No Template' })).toBeInTheDocument()
  })

  it('marks "No Template" as the default when no default template is set', () => {
    renderForm({}, { roleplayTemplates: TEMPLATES, defaultRoleplayTemplateId: null })

    expect(templateSelect().value).toBe('')
    expect(screen.getByRole('option', { name: 'No Template (default)' })).toBeInTheDocument()
  })

  it('records an explicit pick as an override', () => {
    const { setOverrides } = renderForm(
      { roleplayTemplateId: 'tpl-house' },
      { roleplayTemplates: TEMPLATES, defaultRoleplayTemplateId: 'tpl-house' }
    )

    fireEvent.change(templateSelect(), { target: { value: 'tpl-classic' } })

    expect(appliedOverrides(setOverrides)).toEqual({ roleplayTemplateId: 'tpl-classic' })
  })

  it('turns "No Template" into an explicit null override', () => {
    const { setOverrides } = renderForm(
      { roleplayTemplateId: 'tpl-house' },
      { roleplayTemplates: TEMPLATES, defaultRoleplayTemplateId: 'tpl-house' }
    )

    fireEvent.change(templateSelect(), { target: { value: '' } })

    expect(appliedOverrides(setOverrides)).toEqual({ roleplayTemplateId: null })
  })
})

// --- The Concierge picker --------------------------------------------------

describe('NewChatForm Concierge picker', () => {
  const conciergeSelect = () =>
    screen.getByRole('combobox', { name: /The Concierge/i }) as HTMLSelectElement

  it('offers the three states as a flat list, no optgroups', () => {
    renderForm()
    const select = conciergeSelect()

    expect(select.querySelectorAll('optgroup')).toHaveLength(0)

    const options = Array.from(select.querySelectorAll('option')).map((o) => o.value)
    expect(options).toEqual(['moderated', 'unmoderated', 'locked'])
  })

  it('starts on Moderated and marks it the default', () => {
    renderForm()
    expect(conciergeSelect().value).toBe('moderated')
    expect(screen.getByRole('option', { name: 'Moderated (default)' })).toBeInTheDocument()
    // Only Moderated carries the suffix.
    expect(screen.getByRole('option', { name: 'Unmoderated' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Locked' })).toBeInTheDocument()
  })

  it.each(['moderated', 'unmoderated', 'locked'] as const)(
    'shows the shared presentation helper sentence for %s',
    (state) => {
      renderForm({ conciergeState: state })
      expect(
        screen.getByText(CONCIERGE_STATE_PRESENTATION[state].detail)
      ).toBeInTheDocument()
    }
  )

  it('records the chosen state as an override', () => {
    const { setOverrides } = renderForm()

    fireEvent.change(conciergeSelect(), { target: { value: 'unmoderated' } })

    expect(setOverrides).toHaveBeenCalledTimes(1)
    expect(appliedOverrides(setOverrides)).toEqual({ conciergeState: 'unmoderated' })
  })

  it("labels the server's default state, whichever it is", () => {
    renderForm({ conciergeState: 'unmoderated' }, { conciergeDefaultState: 'unmoderated' })
    expect(screen.getByRole('option', { name: 'Unmoderated (default)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Moderated' })).toBeInTheDocument()
  })
})

// --- Ask the Host to set the scene (Scenario Builder entry point) ----------

function connectionProfile(overrides: Record<string, unknown> = {}) {
  return {
    id: 'profile-1',
    name: 'Sonnet',
    provider: 'anthropic',
    modelName: 'claude-sonnet-5',
    isDefault: true,
    ...overrides,
  }
}

function hostButton() {
  return screen.getByRole('button', { name: /Ask the Host to set the scene/i })
}

describe('NewChatForm — Ask the Host to set the scene', () => {
  it('is disabled while creating', () => {
    renderForm({}, { creating: true, profiles: [connectionProfile()] })
    expect(hostButton()).toBeDisabled()
  })

  it('is disabled when there are no connection profiles', () => {
    renderForm({}, { profiles: [] })
    expect(hostButton()).toBeDisabled()
  })

  it('is enabled with at least one profile and not creating', () => {
    renderForm({}, { profiles: [connectionProfile()] })
    expect(hostButton()).not.toBeDisabled()
  })

  it("fills state.scenario from the builder's scene and clears every preset pointer, and remounts the editor", () => {
    const { setOverrides } = renderForm(
      {
        scenario: 'old notes',
        scenarioSelection: { kind: 'group', groupId: 'group-1', path: 'group/z.md' },
      },
      { profiles: [connectionProfile()] }
    )

    // A preset is held, so the editor is labelled for notes beneath it.
    const editorBefore = screen.getByLabelText('Additional scenario notes')
    const keyBefore = editorBefore.getAttribute('data-remount-key')

    // Open the (mocked, dynamically-loaded) builder dialog.
    fireEvent.click(hostButton())
    // The stub's "Use" button fires onUse('A scene from the Host.').
    fireEvent.click(screen.getByRole('button', { name: 'Use built scene' }))

    expect(setOverrides).toHaveBeenCalledTimes(1)
    expect(appliedOverrides(setOverrides).scenario).toEqual({
      selection: { kind: 'custom' },
      notes: 'A scene from the Host.',
    })

    // scenarioEditorKey is real internal state (setOverrides above is a spy
    // that never applies), so the remount happens regardless.
    const editorAfter = screen.getByLabelText('Additional scenario notes')
    expect(editorAfter.getAttribute('data-remount-key')).not.toBe(keyBefore)
  })
})

describe('NewChatForm — selecting a scene the Host just filed', () => {
  const GROUP_OPTION = {
    path: 'Scenarios/aerodrome.md',
    filename: 'aerodrome.md',
    name: 'Aerodrome',
    isDefault: false,
    body: 'Dawn on the downs.',
    groupId: 'group-1',
    groupName: 'Aeronauts Club',
  }

  async function saveWith(target: unknown, fresh: unknown) {
    ;(globalThis as { __savedTarget?: unknown }).__savedTarget = target
    const refetchScenarioTiers = jest.fn().mockResolvedValue(fresh)
    const view = renderForm({ scenario: 'old notes' }, { profiles: [connectionProfile()], refetchScenarioTiers })
    fireEvent.click(hostButton())
    fireEvent.click(screen.getByRole('button', { name: 'Saved built scene' }))
    await waitFor(() => expect(refetchScenarioTiers).toHaveBeenCalled())
    // Let the handler's continuation after the awaited refetch run.
    await new Promise((r) => setTimeout(r, 0))
    return view
  }

  const applyAll = (setOverrides: jest.Mock) =>
    appliedOverrides(setOverrides, { scenario: { selection: { kind: 'custom' }, notes: 'old notes' } })

  it('selects a group preset the re-read tiers now offer, and clears the custom text', async () => {
    const { setOverrides } = await saveWith(
      { kind: 'group', groupId: 'group-1', path: GROUP_OPTION.path },
      { general: [], project: null, group: [GROUP_OPTION] },
    )
    expect(applyAll(setOverrides).scenario).toEqual({
      selection: { kind: 'group', groupId: 'group-1', path: GROUP_OPTION.path },
      notes: '',
    })
  })

  it('leaves the form alone when the saved tier is not offered here', async () => {
    const { setOverrides } = await saveWith(
      { kind: 'group', groupId: 'group-1', path: GROUP_OPTION.path },
      { general: [], project: null, group: null },
    )
    expect(setOverrides).not.toHaveBeenCalled()
  })

  it('selects a general preset when the re-read general tier carries it', async () => {
    const { setOverrides } = await saveWith(
      { kind: 'general', path: GENERAL_SCENARIO.path },
      { general: [GENERAL_SCENARIO], project: null, group: null },
    )
    expect(applyAll(setOverrides).scenario).toEqual({
      selection: { kind: 'general', path: GENERAL_SCENARIO.path },
      notes: '',
    })
  })
})

// --- One selection: what is shown is what is held ---------------------------

describe('NewChatForm — the scenario selection drives the display', () => {
  const PROJECT_DEFAULT = {
    path: 'Scenarios/atrium.md',
    filename: 'atrium.md',
    name: 'The Atrium',
    isDefault: true,
    body: 'Glass overhead.',
  }
  const STUDY = { id: 'sc-study', title: 'Her Study', content: 'Books to the ceiling.' }
  const alice = makeChar('a', 'Alice', { scenarios: [STUDY], defaultScenarioId: STUDY.id })

  const scenarioSelect = () =>
    document.getElementById('new-chat-scenario-select') as HTMLSelectElement

  it("shows the character's default, not the project's, when the selection names the character (regression)", () => {
    // The old form displayed the character default while submitting the
    // project default. With one selection the two cannot disagree: the select,
    // the preview and the override note all read `state.scenarioSelection`.
    renderForm(
      { scenarioSelection: { kind: 'character', scenarioId: STUDY.id } },
      { selectedCharacters: [llm(alice)], projectScenarios: [PROJECT_DEFAULT] },
    )

    expect(scenarioSelect().value).toBe(STUDY.id)
    expect(screen.getByText('Books to the ceiling.')).toBeInTheDocument()
    expect(screen.queryByText('Glass overhead.')).not.toBeInTheDocument()
    expect(screen.queryByText(/Using the project default/)).not.toBeInTheDocument()
  })

  it('offers the character default as a switch when the project default is held', () => {
    const { setOverrides } = renderForm(
      { scenarioSelection: { kind: 'project', path: PROJECT_DEFAULT.path }, scenario: 'notes' },
      { selectedCharacters: [llm(alice)], projectScenarios: [PROJECT_DEFAULT] },
    )

    expect(scenarioSelect().value).toBe(`project:${PROJECT_DEFAULT.path}`)
    expect(screen.getByText('Glass overhead.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: STUDY.title }))

    expect(appliedOverrides(setOverrides).scenario).toEqual({
      selection: { kind: 'character', scenarioId: STUDY.id },
      notes: '',
    })
  })

  it('always renders the dropdown, with Browse, even when no tier has anything to offer', () => {
    renderForm()
    const select = scenarioSelect()
    expect(select).toBeInTheDocument()
    const values = Array.from(select.querySelectorAll('option')).map((o) => o.value)
    expect(values).toEqual(['__custom__', '__browse__'])
  })

  it('treats "Browse all scenarios…" as an action, never a selection', () => {
    const { setOverrides } = renderForm({}, { generalScenarios: [GENERAL_SCENARIO] })
    // The browser fetches the catalogue on open; give it an empty one.
    ;(global.fetch as jest.Mock).mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ sources: [] }),
    }))

    fireEvent.change(scenarioSelect(), { target: { value: '__browse__' } })

    expect(setOverrides).not.toHaveBeenCalled()
    expect(scenarioSelect().value).toBe('__custom__')
  })

  it('shows a store pick under "Elsewhere" with its body read by ref, and the notes hint', async () => {
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.includes('action=read') ? { scenario: { body: 'A borrowed scene.' } } : {},
    }))

    renderForm({
      scenarioSelection: {
        kind: 'store',
        mountPointId: 'mp-9',
        path: 'Scenarios/borrowed.md',
        label: 'Bob › Borrowed',
      },
    })

    const elsewhere = scenarioSelect().querySelector('optgroup[label="Elsewhere"]')
    expect(elsewhere).not.toBeNull()
    expect(within(elsewhere as HTMLElement).getByRole('option', { name: 'Bob › Borrowed' })).toBeInTheDocument()
    expect(scenarioSelect().value).toBe('store:mp-9:Scenarios/borrowed.md')

    expect(await screen.findByText('A borrowed scene.')).toBeInTheDocument()
    expect(screen.getByText(/added beneath the scenario above/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Additional scenario notes')).toBeInTheDocument()

    const readCall = (global.fetch as jest.Mock).mock.calls.find(([u]) => String(u).includes('action=read'))
    expect(readCall[0]).toBe(
      '/api/v1/scenarios?action=read&mountPointId=mp-9&path=Scenarios%2Fborrowed.md',
    )
  })
})

// --- More options: four fields shown, the rest folded ----------------------

describe('NewChatForm — More options', () => {
  beforeEach(() => {
    window.localStorage.removeItem(MORE_OPTIONS_KEY)
  })

  const alice = makeChar('a', 'Alice', {
    systemPrompts: [
      { id: 'sp-1', name: 'Plain', content: '', isDefault: true },
      { id: 'sp-2', name: 'Florid', content: '', isDefault: false },
    ],
  } as Partial<Character>)
  const bob = makeChar('b', 'Bob', { controlledBy: 'user' })
  const PROJECTS = [{ id: 'proj-1', name: 'The Lighthouse', color: null }]

  /** A single-character start (picker collapsed), with a project list. */
  function renderSingle(
    stateOverrides: Partial<NewChatFormState> = {},
    fields: Partial<NewChatFormContextValue> = {},
  ) {
    return renderForm(
      stateOverrides,
      {
        profiles: [connectionProfile()],
        selectedCharacters: [{ ...llm(alice), selectedSystemPromptId: 'sp-1' }, user(bob)],
        availableProjects: PROJECTS,
        roleplayTemplates: TEMPLATES,
        ...fields,
      },
      { showSingleCharacterControls: true },
    )
  }

  const toggle = () => screen.getByRole('button', { name: 'More options' })
  const region = () => document.getElementById(toggle().getAttribute('aria-controls')!)!

  it('shows the connection profile, Play As and the project picker, and folds the rest', () => {
    renderSingle()

    expect(screen.getByLabelText('Connection Profile *')).toBeVisible()
    expect(screen.getByLabelText('Play As (Optional)')).toBeVisible()
    expect(screen.getByLabelText('File this chat under a project')).toBeVisible()

    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(region()).not.toBeVisible()
    // Out of the accessibility tree while closed …
    expect(screen.queryByRole('checkbox', { name: /Make this an autonomous room/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /The Concierge/i })).not.toBeInTheDocument()
    // … but still mounted, so nothing typed in it is lost.
    for (const label of ['System Prompt', 'Roleplay Template', 'Starting scenario']) {
      expect(within(region()).getByLabelText(label)).not.toBeVisible()
    }
    expect(within(region()).getByText('Date and time')).not.toBeVisible()
  })

  it('holds the folded fields in the order the spec gives', () => {
    renderSingle()
    fireEvent.click(toggle())

    const text = region().textContent ?? ''
    const order = [
      'Make this an autonomous room',
      'System Prompt',
      'Subprompts',
      'Roleplay Template',
      'Image Generation Profile',
      'The Concierge',
      'Starting Scenario',
      'Auto-generate character avatars',
      'Date and time',
    ].map((label) => text.indexOf(label))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect([...order].sort((x, y) => x - y)).toEqual(order)
  })

  it('opens on a click and remembers it for the next dialog', () => {
    const { view } = renderSingle()
    fireEvent.click(toggle())

    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(region()).toBeVisible()
    expect(screen.getByRole('combobox', { name: /The Concierge/i })).toBeVisible()
    expect(window.localStorage.getItem(MORE_OPTIONS_KEY)).toBe('true')

    view.unmount()
    renderSingle()
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(region()).toBeVisible()

    fireEvent.click(toggle())
    expect(region()).not.toBeVisible()
    expect(window.localStorage.getItem(MORE_OPTIONS_KEY)).toBe('false')
  })

  it('is forced open while the autonomous box is ticked, without writing the stored choice', () => {
    const autonomousOn = { autonomous: { ...makeState().autonomous, enabled: true } }
    const fields = {
      profiles: [connectionProfile()],
      selectedCharacters: [llm(alice), llm(makeChar('c', 'Carol'))],
    }
    const value = makeContext(autonomousOn, fields)
    const { rerender } = renderWithQuery(
      <NewChatFormContext.Provider value={value}>
        <NewChatForm />
      </NewChatFormContext.Provider>,
    )

    // A link with autonomous=1 opens the dialog with the box ticked: the fold
    // is open on arrival, and the room's own card (where its one validation
    // error, a bad schedule, is drawn) shows.
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(toggle()).toBeDisabled()
    expect(region()).toBeVisible()
    expect(screen.getByTestId('autonomous-room-card')).toBeVisible()
    expect(screen.getByText(/Invalid cron/)).toBeVisible()
    expect(window.localStorage.getItem(MORE_OPTIONS_KEY)).not.toBe('true')

    // Untick: the fold returns to what the user last chose (closed).
    rerender(
      <NewChatFormContext.Provider value={makeContext({}, fields)}>
        <NewChatForm />
      </NewChatFormContext.Provider>,
    )
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(toggle()).not.toBeDisabled()
    expect(region()).not.toBeVisible()
  })

  it('names the folded fields that hold a value while closed', () => {
    renderSingle(
      {
        roleplayTemplateId: 'tpl-house',
        conciergeState: 'unmoderated',
        scenarioSelection: { kind: 'general', path: GENERAL_SCENARIO.path },
        timestampConfig: { mode: 'START_ONLY' } as NewChatFormState['timestampConfig'],
      },
      {
        generalScenarios: [GENERAL_SCENARIO],
        defaultRoleplayTemplateId: 'tpl-house',
        selectedCharacters: [{ ...llm(alice), selectedSystemPromptId: 'sp-2' }, user(bob)],
      },
    )

    expect(screen.getByTestId('new-chat-more-options-in-use')).toHaveTextContent(
      'Set inside: System Prompt, Roleplay Template, The Concierge, Starting Scenario, Date and time',
    )

    // Open, the fields speak for themselves.
    fireEvent.click(toggle())
    expect(screen.queryByTestId('new-chat-more-options-in-use')).not.toBeInTheDocument()
  })

  it('says nothing under the closed fold when every folded field is at rest', () => {
    renderSingle()
    expect(screen.queryByTestId('new-chat-more-options-in-use')).not.toBeInTheDocument()
  })
})
