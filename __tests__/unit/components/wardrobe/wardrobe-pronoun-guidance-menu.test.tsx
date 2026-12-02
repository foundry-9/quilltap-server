/**
 * Pronoun guidance from the Wardrobe row menu.
 *
 *  - the entry is on manageable rows (nested component rows included), never
 *    on a borrowed one, and not at all when the surface omits the handler;
 *  - its ticks read from the item; Everyone is ticked and disabled when the
 *    item has no guidance;
 *  - a leaf writes at once, as a delta, with no dialog;
 *  - an outfit asks "and the pieces?" with the count of pieces that would
 *    actually change, and each of the three answers sends the right request
 *    (or none);
 *  - the dialog is skipped when no piece would change;
 *  - a piece in another wardrobe is counted apart and never asked about;
 *  - the prompt counts as one of the actions' overlays.
 *
 * The browser runs on the real `useWardrobeItemActions`, so the request that
 * leaves is the one the hook builds.
 */

import React from 'react'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { WardrobeBrowser } from '@/components/wardrobe/WardrobeBrowser'
import { WardrobeItemRow } from '@/components/wardrobe/wardrobe-item-row'
import { useWardrobeItemActions } from '@/components/wardrobe/hooks/useWardrobeItemActions'
import type { WardrobeListData } from '@/components/wardrobe/hooks/useWardrobeListData'
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container'
import type { PronounGuidanceFilter } from '@/lib/hooks/use-pronoun-guidance-filter'
import { showSuccessToast } from '@/lib/toast'

jest.mock('@/lib/toast', () => ({
  showErrorToast: jest.fn(),
  showSuccessToast: jest.fn(),
}))

const CHAR = 'char-1'
const OWN_ORIGIN = { scope: 'character' as const, id: CHAR, name: 'Alice' }
const PROJECT_ORIGIN = { scope: 'project' as const, id: 'proj-1', name: 'Blackwood' }
const WAIT = { timeout: 4000 }

function item(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title,
    folder: '',
    types: ['top'],
    componentItemIds: [] as string[],
    isDefault: false,
    replace: false,
    characterId: CHAR as string | null,
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    origin: OWN_ORIGIN as typeof OWN_ORIGIN | typeof PROJECT_ORIGIN,
    ...extra,
  }
}

// The spec's worked example, plus a piece borrowed from a project.
const OVERALLS = item('overalls', 'Cropped Denim Overalls')
const FLANNEL = item('flannel', 'Plaid Flannel Shirt', { pronounGuidance: ['he', 'she'] })
const BANDANA = item('bandana', 'Red Bandana Headscarf', { pronounGuidance: ['she'] })
const CAPE = item('cape', 'Project Cape', { characterId: null, origin: PROJECT_ORIGIN })
const ROMP = item('romp', 'Autumn Orchard Romp', { componentItemIds: ['overalls', 'flannel', 'bandana'] })
const MATCHED = item('matched', 'Matched Set', { componentItemIds: ['flannel', 'bandana'] })
const TRAVELLER = item('traveller', 'Travelling Rig', { componentItemIds: ['overalls', 'cape'] })

type Item = ReturnType<typeof item>

function makeData(items: Item[]): WardrobeListData {
  return {
    listItems: items as never,
    resolutionPool: items as never,
    characterItems: [],
    loading: false,
    projectId: null,
    canManage: ((i: { characterId?: string | null }) => Boolean(i.characterId)) as never,
  }
}

let posts: Array<{ url: string; body: unknown }>

function routeFetch(componentsChanged = 0) {
  posts = []
  global.fetch = jest.fn(async (url: unknown, init?: { method?: string; body?: string }) => {
    const href = String(url)
    let payload: unknown = { folders: [] }
    if (init?.method === 'POST') {
      posts.push({ url: href, body: JSON.parse(init.body ?? 'null') })
      payload = { items: [], componentsChanged }
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    }
  }) as unknown as typeof fetch
}

const container: WardrobeContainer = { scope: 'character', id: CHAR }
function Harness({ data, pronounFilter }: { data: WardrobeListData; pronounFilter?: PronounGuidanceFilter }) {
  const actions = useWardrobeItemActions({ container, chatId: null, requestConfirmation: async () => true })
  return (
    <div data-testid="harness" data-overlay-open={String(actions.overlayOpen)}>
      <WardrobeBrowser
        container={container}
        data={data}
        actions={actions}
        showArchived={false}
        onShowArchivedChange={jest.fn()}
        pronounFilter={pronounFilter}
      />
    </div>
  )
}

function renderBrowser(items: Item[], pronounFilter?: PronounGuidanceFilter) {
  renderWithQuery(<Harness data={makeData(items)} pronounFilter={pronounFilter} />)
}

/** The row card holding the item with this title. */
function rowOf(title: string): HTMLElement {
  const card = screen.getByTitle(title).closest('.qt-card-interactive')
  if (!card) throw new Error(`no row for ${title}`)
  return card as HTMLElement
}

/** Open a row's ⋮ and drill into Pronoun guidance. */
function openGuidance(title: string) {
  // The row's own ⋮ is the first one in its card (nested rows come after).
  fireEvent.click(within(rowOf(title)).getAllByRole('button', { name: 'More actions' })[0])
  fireEvent.click(screen.getByRole('menuitem', { name: /Pronoun guidance/ }))
}

const tick = (label: string) => fireEvent.click(screen.getByRole('menuitemcheckbox', { name: label }))
const showOutfits = () => fireEvent.click(screen.getByRole('tab', { name: 'Outfits' }))
const dialog = () => screen.queryByTestId('pronoun-guidance-scope-dialog')
/** Whether the actions hook counts an overlay as open (bug 229). */
const overlayOpen = () => screen.getByTestId('harness').getAttribute('data-overlay-open') === 'true'

beforeEach(() => {
  jest.clearAllMocks()
  routeFetch()
})

describe('the Pronoun guidance entry', () => {
  it('is offered on a manageable row and not on a borrowed one', () => {
    renderBrowser([OVERALLS, CAPE])

    fireEvent.click(within(rowOf('Cropped Denim Overalls')).getByRole('button', { name: 'More actions' }))
    const entries = screen.getAllByRole('menuitem').map((b) => b.getAttribute('data-action'))
    expect(entries).toContain('pronoun-guidance')
    // After the default-outfit star, before Duplicate.
    expect(entries.indexOf('pronoun-guidance')).toBe(entries.indexOf('default') + 1)
    expect(entries.indexOf('duplicate')).toBe(entries.indexOf('pronoun-guidance') + 1)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

    // A borrowed piece is filed under its own wardrobe's tier row.
    fireEvent.click(screen.getByTestId('wardrobe-tier-row'))
    fireEvent.click(within(rowOf('Project Cape')).getByRole('button', { name: 'More actions' }))
    expect(screen.getAllByRole('menuitem').map((b) => b.getAttribute('data-action'))).toEqual([
      'transfer-move',
      'transfer-copy',
    ])
  })

  it('does not render when the surface omits the handler', () => {
    const noop = jest.fn()
    renderWithQuery(
      <WardrobeItemRow
        item={OVERALLS as never}
        allItems={[OVERALLS] as never}
        inChat={false}
        onToggleDefault={noop}
        onEdit={noop}
        onDuplicate={noop}
        onMove={noop}
        onCopy={noop}
        onDelete={noop}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.queryByRole('menuitem', { name: /Pronoun guidance/ })).toBeNull()
  })

  it('ticks what the item has; Everyone is ticked and disabled only without guidance', () => {
    renderBrowser([OVERALLS, FLANNEL])

    openGuidance('Plaid Flannel Shirt')
    const state = () =>
      screen.getAllByRole('menuitemcheckbox').map((b) => [b.textContent, b.getAttribute('aria-checked')])
    expect(state()).toEqual([
      ['Everyone', 'false'],
      ['✓He/Him/His', 'true'],
      ['✓She/Her/Her', 'true'],
      ['They/Them/Their', 'false'],
      ['It/It/Its', 'false'],
    ])
    expect(screen.getByRole('menuitemcheckbox', { name: 'Everyone' })).toBeEnabled()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

    openGuidance('Cropped Denim Overalls')
    expect(screen.getByRole('menuitemcheckbox', { name: 'Everyone' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('menuitemcheckbox', { name: 'Everyone' })).toBeDisabled()
  })
})

describe('a leaf item', () => {
  it('writes the tick at once as a delta, with no dialog', async () => {
    renderBrowser([OVERALLS, FLANNEL])
    openGuidance('Cropped Denim Overalls')
    tick('She/Her/Her')

    await waitFor(() => expect(posts).toHaveLength(1), WAIT)
    expect(dialog()).toBeNull()
    expect(posts[0]).toEqual({
      url: `/api/v1/characters/${CHAR}/wardrobe?action=pronoun-guidance`,
      body: { itemIds: ['overalls'], change: { op: 'add', subject: 'she' }, components: 'none' },
    })
    await waitFor(
      () =>
        expect(showSuccessToast).toHaveBeenCalledWith(
          '"Cropped Denim Overalls" is henceforth cut for She/Her/Her',
        ),
      WAIT,
    )
  })

  it('unticks a set it has, and Everyone clears the lot', async () => {
    renderBrowser([FLANNEL])
    openGuidance('Plaid Flannel Shirt')
    tick('He/Him/His')
    await waitFor(() => expect(posts).toHaveLength(1), WAIT)
    expect(posts[0].body).toMatchObject({ change: { op: 'remove', subject: 'he' } })

    openGuidance('Plaid Flannel Shirt')
    tick('Everyone')
    await waitFor(() => expect(posts).toHaveLength(2), WAIT)
    expect(posts[1].body).toEqual({ itemIds: ['flannel'], change: { op: 'clear' }, components: 'none' })
  })

  it('says so when the Pronoun-aware list will now drop it', async () => {
    const he = (i: { pronounGuidance?: readonly string[] | null }) =>
      (i.pronounGuidance?.length ?? 0) === 0 || (i.pronounGuidance ?? []).includes('he')
    const filter: PronounGuidanceFilter = {
      applies: true,
      aware: true,
      setAware: jest.fn(),
      shows: he,
      offer: (items) => items.filter(he),
      countHeldBack: () => 0,
    }
    renderBrowser([OVERALLS], filter)
    openGuidance('Cropped Denim Overalls')
    tick('She/Her/Her')

    await waitFor(
      () =>
        expect(showSuccessToast).toHaveBeenCalledWith(expect.stringContaining('It retires from the present list')),
      WAIT,
    )
  })
})

describe('an outfit', () => {
  it('asks about the pieces, counting only those that would change', async () => {
    renderBrowser([ROMP, OVERALLS, FLANNEL, BANDANA])
    showOutfits()
    openGuidance('Autumn Orchard Romp')
    tick('She/Her/Her')

    const prompt = await screen.findByTestId('pronoun-guidance-scope-dialog', undefined, WAIT)
    expect(within(prompt).getByText('A Matter of Tailoring')).toBeInTheDocument()
    expect(prompt).toHaveTextContent(
      '"Autumn Orchard Romp" is henceforth cut for She/Her/Her. Shall its 1 piece be marked likewise',
    )
    expect(prompt).not.toHaveTextContent('another wardrobe')
    expect(posts).toHaveLength(0)
    expect(overlayOpen()).toBe(true)
    await waitFor(
      () => expect(within(prompt).getByRole('button', { name: 'The outfit and its pieces' })).toHaveFocus(),
      WAIT,
    )
  })

  it('"The outfit and its pieces" sends components: apply and reports the server\'s count', async () => {
    routeFetch(1)
    renderBrowser([ROMP, OVERALLS, FLANNEL, BANDANA])
    showOutfits()
    openGuidance('Autumn Orchard Romp')
    tick('She/Her/Her')
    fireEvent.click(await screen.findByRole('button', { name: 'The outfit and its pieces' }, WAIT))

    await waitFor(() => expect(posts).toHaveLength(1), WAIT)
    expect(posts[0].body).toEqual({
      itemIds: ['romp'],
      change: { op: 'add', subject: 'she' },
      components: 'apply',
    })
    expect(dialog()).toBeNull()
    await waitFor(
      () =>
        expect(showSuccessToast).toHaveBeenCalledWith(
          '"Autumn Orchard Romp" is henceforth cut for She/Her/Her, and 1 piece with it',
        ),
      WAIT,
    )
    expect(overlayOpen()).toBe(false)
  })

  it('"Only the outfit" sends components: none', async () => {
    renderBrowser([ROMP, OVERALLS, FLANNEL, BANDANA])
    showOutfits()
    openGuidance('Autumn Orchard Romp')
    tick('She/Her/Her')
    fireEvent.click(await screen.findByRole('button', { name: 'Only the outfit' }, WAIT))

    await waitFor(() => expect(posts).toHaveLength(1), WAIT)
    expect(posts[0].body).toEqual({
      itemIds: ['romp'],
      change: { op: 'add', subject: 'she' },
      components: 'none',
    })
    expect(dialog()).toBeNull()
  })

  it('Cancel writes nothing', async () => {
    renderBrowser([ROMP, OVERALLS, FLANNEL, BANDANA])
    showOutfits()
    openGuidance('Autumn Orchard Romp')
    tick('She/Her/Her')
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }, WAIT))

    await waitFor(() => expect(dialog()).toBeNull(), WAIT)
    expect(posts).toHaveLength(0)
    expect(showSuccessToast).not.toHaveBeenCalled()
  })

  it('skips the dialog when no piece would change', async () => {
    renderBrowser([MATCHED, FLANNEL, BANDANA])
    showOutfits()
    openGuidance('Matched Set')
    tick('She/Her/Her')

    await waitFor(() => expect(posts).toHaveLength(1), WAIT)
    expect(dialog()).toBeNull()
    expect(posts[0].body).toEqual({
      itemIds: ['matched'],
      change: { op: 'add', subject: 'she' },
      components: 'none',
    })
  })

  it('counts a piece in another wardrobe apart, and never among those to change', async () => {
    renderBrowser([TRAVELLER, OVERALLS, CAPE])
    showOutfits()
    openGuidance('Travelling Rig')
    tick('They/Them/Their')

    const prompt = await screen.findByTestId('pronoun-guidance-scope-dialog', undefined, WAIT)
    expect(prompt).toHaveTextContent('Shall its 1 piece be marked likewise')
    expect(prompt).toHaveTextContent(
      '1 of its pieces hangs in another wardrobe and will be left precisely as it is.',
    )
  })

  it('offers the entry on a nested component row, which writes as a leaf', async () => {
    renderBrowser([ROMP, OVERALLS, FLANNEL, BANDANA])
    showOutfits()
    fireEvent.click(within(rowOf('Autumn Orchard Romp')).getByRole('button', { name: 'Expand components' }))
    openGuidance('Red Bandana Headscarf')
    tick('She/Her/Her')

    await waitFor(() => expect(posts).toHaveLength(1), WAIT)
    expect(dialog()).toBeNull()
    expect(posts[0].body).toEqual({
      itemIds: ['bandana'],
      change: { op: 'remove', subject: 'she' },
      components: 'none',
    })
  })
})
