/**
 * The one provider badge (refactor-4-17-profile-kernel.md §5.6): `ProviderIcon`
 * draws the plugin's icon, or its abbreviation on a neutral
 * `qt-badge-secondary` tile; `ProviderBadge` is the pill (mark + display
 * name). Both read the provider catalogue (`GET /api/v1/providers`).
 */

import React from 'react'
import { screen, waitFor } from '@testing-library/react'
import { ProviderBadge, ProviderIcon } from '@/components/providers/ProviderIcon'
import { renderWithQuery } from '../../../helpers/renderWithQuery'

const mockFetch = global.fetch as jest.Mock

const ICON_PATH = 'M12 2L3 7.5v9L12 22l9-5.5v-9L12 2z'

const CATALOGUE = [
  {
    name: 'WIDGETWORKS',
    displayName: 'Widgetworks',
    abbreviation: 'WGW',
    icon: { viewBox: '0 0 24 24', paths: [{ d: ICON_PATH, fill: 'currentColor' }] },
    type: 'llm',
  },
  { name: 'GADGETRY', displayName: 'Gadgetry Local', abbreviation: 'GDG', icon: null, type: 'llm' },
  // Icon data with nothing in it to draw: the abbreviation stands in.
  { name: 'HOLLOW', displayName: 'Hollow Co', abbreviation: 'HLW', icon: { viewBox: '0 0 24 24' }, type: 'llm' },
]

beforeEach(() => {
  mockFetch.mockReset()
  mockFetch.mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ providers: CATALOGUE }),
  }))
})

/** Wait until the catalogue has loaded: the known provider's label is its display name. */
async function loaded(container: HTMLElement, provider: string, label: string): Promise<HTMLElement> {
  await waitFor(
    () => expect(container.querySelector(`[data-provider-icon="${provider}"]`)?.getAttribute('aria-label')).toBe(label),
    { timeout: 4000 },
  )
  return container.querySelector<HTMLElement>(`[data-provider-icon="${provider}"]`)!
}

describe('ProviderIcon', () => {
  it("draws the plugin's icon, named with the display name", async () => {
    const { container } = renderWithQuery(<ProviderIcon provider="WIDGETWORKS" className="h-4 w-4" />)
    const mark = await loaded(container, 'WIDGETWORKS', 'Widgetworks')
    expect(mark.tagName.toLowerCase()).toBe('svg')
    expect(mark).toHaveAttribute('role', 'img')
    expect(mark).toHaveClass('qt-provider-icon', 'h-4', 'w-4')
    expect(mark.querySelector('path')).toHaveAttribute('d', ICON_PATH)
    expect(mark).not.toHaveClass('qt-badge-secondary')
    expect(screen.getByRole('img', { name: 'Widgetworks' })).toBe(mark)
  })

  it("draws the plugin's abbreviation on a neutral tile when the plugin has no icon", async () => {
    const { container } = renderWithQuery(<ProviderIcon provider="GADGETRY" />)
    const mark = await loaded(container, 'GADGETRY', 'Gadgetry Local')
    expect(mark).toHaveClass('qt-badge-secondary', 'qt-provider-icon-tile')
    expect(mark).toHaveTextContent('GDG')
    expect(mark.querySelector('path')).toBeNull()
    expect(mark.getAttribute('style')).toBeNull()
  })

  it('falls back to the abbreviation when the icon data holds nothing to draw', async () => {
    const { container } = renderWithQuery(<ProviderIcon provider="HOLLOW" />)
    const mark = await loaded(container, 'HOLLOW', 'Hollow Co')
    expect(mark).toHaveClass('qt-badge-secondary')
    expect(mark).toHaveTextContent('HLW')
  })

  it('names an unknown provider by its raw name and abbreviates it', async () => {
    const { container } = renderWithQuery(
      <>
        <ProviderIcon provider="WIDGETWORKS" />
        <ProviderIcon provider="RETIRED_ENGINE" />
      </>,
    )
    await loaded(container, 'WIDGETWORKS', 'Widgetworks')
    const mark = container.querySelector<HTMLElement>('[data-provider-icon="RETIRED_ENGINE"]')!
    expect(mark).toHaveAttribute('aria-label', 'RETIRED_ENGINE')
    expect(mark).toHaveClass('qt-badge-secondary')
    expect(mark).toHaveTextContent('RET')
  })

  it('is hidden from assistive technology when decorative', async () => {
    const { container } = renderWithQuery(<ProviderIcon provider="GADGETRY" decorative />)
    await waitFor(() => expect(container).toHaveTextContent('GDG'), { timeout: 4000 })
    const mark = container.querySelector('[data-provider-icon="GADGETRY"]')!
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    expect(mark).not.toHaveAttribute('role')
    expect(mark).not.toHaveAttribute('aria-label')
  })
})

describe('ProviderBadge', () => {
  it("is a neutral pill with the plugin's mark and display name", async () => {
    const { container } = renderWithQuery(<ProviderBadge provider="WIDGETWORKS" />)
    await waitFor(() => expect(container).toHaveTextContent('Widgetworks'), { timeout: 4000 })
    const pill = container.querySelector<HTMLElement>('[data-provider-badge="WIDGETWORKS"]')!
    expect(pill).toHaveClass('qt-badge-secondary', 'qt-provider-badge')
    expect(pill).toHaveTextContent(/^Widgetworks$/)
    // The name is written in the pill, so the mark inside is decorative.
    const mark = pill.querySelector('[data-provider-icon="WIDGETWORKS"]')!
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    expect(mark.querySelector('path')).toHaveAttribute('d', ICON_PATH)
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('shows the raw name for a provider the catalogue does not know', async () => {
    const { container } = renderWithQuery(
      <>
        <ProviderBadge provider="GADGETRY" />
        <ProviderBadge provider="RETIRED_ENGINE" />
      </>,
    )
    await waitFor(() => expect(container).toHaveTextContent('Gadgetry Local'), { timeout: 4000 })
    const pill = container.querySelector<HTMLElement>('[data-provider-badge="RETIRED_ENGINE"]')!
    // The hidden tile carries "RET"; the written name is the raw provider name.
    expect(pill.lastChild?.textContent).toBe('RETIRED_ENGINE')
    expect(pill.querySelector('[data-provider-icon="RETIRED_ENGINE"]')).toHaveTextContent('RET')
    expect(pill).toHaveClass('qt-badge-secondary')
  })
})
