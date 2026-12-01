/**
 * Regression for #377: the built-in Default theme has no bundle, so the preview
 * modal's Export button always failed for it. Export is now offered only for
 * bundle themes.
 */
import React from 'react'
import { screen, fireEvent } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { ThemeSelector } from '@/components/settings/appearance/ThemeSelector'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))
jest.mock('@/components/providers/workspace-provider', () => ({ useWorkspaceOptional: () => null }))
jest.mock('@/components/providers/theme-provider', () => ({
  useTheme: () => ({ refusedThemes: [] }),
}))
jest.mock('@/components/settings/appearance/components/ThemeCard', () => ({
  ThemeCard: ({ theme, onToggleExpand }: { theme: { name: string } | null; onToggleExpand?: () => void }) => (
    <button onClick={onToggleExpand}>card-{theme ? theme.name : 'Default'}</button>
  ),
}))
jest.mock('@/components/settings/appearance/components/RefusedThemes', () => ({ RefusedThemes: () => null }))
jest.mock('@/components/settings/appearance/components/ThemePreviewModal', () => ({
  ThemePreviewModal: ({ isOpen, onExport }: { isOpen: boolean; onExport?: () => void }) =>
    isOpen ? (
      <div data-testid="modal">{onExport && <button onClick={onExport}>Export</button>}</div>
    ) : null,
}))
jest.mock('@/components/ui/icon', () => ({ Icon: () => null }))
jest.mock('@/components/ui/brand-name', () => ({ BrandName: () => null }))
jest.mock('@/lib/query/fetcher', () => ({
  ApiFetchError: class extends Error {},
  apiErrorMessage: (_e: unknown, f: string) => f,
  apiFetch: jest.fn(async () => ({})),
}))

const bundle = { id: 'ornate', name: 'Ornate', source: 'bundle', supportsDarkMode: true } as never

function renderSelector() {
  return renderWithQuery(
    <ThemeSelector
      activeThemeId={null}
      onThemeSelect={jest.fn()}
      availableThemes={[bundle]}
      onRefreshThemes={async () => undefined}
    />
  )
}

describe('ThemeSelector preview Export (#377)', () => {
  it('offers no Export for the built-in Default theme', () => {
    renderSelector()
    fireEvent.click(screen.getByText('card-Default'))
    expect(screen.getByTestId('modal')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
  })

  it('still offers Export for a bundle theme', () => {
    renderSelector()
    fireEvent.click(screen.getByText('card-Ornate'))
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument()
  })
})
