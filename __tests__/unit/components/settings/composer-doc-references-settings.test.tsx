/** The Document references (`#`) composer toggle: on by default, saves the new value. */
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { ComposerDocReferencesSettings } from '@/components/settings/chat-settings/ComposerDocReferencesSettings'

const box = () => screen.getByRole('checkbox', { name: /Document references/ })

describe('ComposerDocReferencesSettings', () => {
  it('is on when the setting is unset', () => {
    render(<ComposerDocReferencesSettings settings={{} as never} saving={false} onChange={jest.fn()} />)
    expect(box()).toBeChecked()
  })

  it('reflects a stored false and saves the change', () => {
    const onChange = jest.fn(async () => undefined)
    render(<ComposerDocReferencesSettings settings={{ composerDocReferences: false } as never} saving={false} onChange={onChange} />)
    expect(box()).not.toBeChecked()
    fireEvent.click(box())
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('is disabled while saving', () => {
    render(<ComposerDocReferencesSettings settings={{} as never} saving onChange={jest.fn()} />)
    expect(box()).toBeDisabled()
  })
})
