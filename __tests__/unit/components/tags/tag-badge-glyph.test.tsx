/**
 * A tag badge draws its glyph through `<Glyph>`: the SVG over the emoji, and
 * "Show icon only" honoured by an SVG alone.
 */

import React from 'react'
import { render, screen } from '@testing-library/react'
import { TagBadge } from '@/components/tags/tag-badge'

jest.mock('@/components/providers/tag-style-provider', () => ({
  useTagStyles: () => ({ getStyleForTag: () => ({}) }),
}))

const MONO = '<svg><path d="M0 0" fill="currentColor"/></svg>'

describe('TagBadge glyph', () => {
  it('shows the SVG over the emoji, as a mask that takes the badge colour', () => {
    const { container } = render(<TagBadge tag={{ id: 't', name: 'Villains' }} styleOverride={{ emoji: '🦹', svg: MONO }} />)
    expect(container.querySelector('.qt-tag-badge-emoji [data-glyph="mask"]')).not.toBeNull()
    expect(container.querySelector('[data-glyph="emoji"]')).toBeNull()
    expect(screen.getByText('Villains')).toBeInTheDocument()
  })

  it('shows the emoji when there is no SVG', () => {
    const { container } = render(<TagBadge tag={{ id: 't', name: 'Villains' }} styleOverride={{ emoji: '🦹' }} />)
    expect(container.querySelector('[data-glyph="emoji"]')?.textContent).toBe('🦹')
  })

  it('hides the name for Show icon only with an SVG alone', () => {
    const { container } = render(
      <TagBadge tag={{ id: 't', name: 'Villains' }} styleOverride={{ svg: MONO, emojiOnly: true }} />,
    )
    expect(screen.queryByText('Villains')).toBeNull()
    expect(container.querySelector('.qt-tag-badge')).toHaveAttribute('title', 'Villains')
  })
})
