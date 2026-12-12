/**
 * First run's step line (S13.P10): the profile page is step 2 of 3; the
 * provider wizard shows step 3 of 3 only when the first-run page passes it,
 * so the Settings wizard, which renders the same layout, shows none.
 */

import React from 'react'
import { render, screen } from '@testing-library/react'
import ProfileSetupPage from '@/app/setup/profile/page'
import { WizardLayout } from '@/components/setup-wizard/WizardLayout'
import ProviderSetupPage from '@/app/setup/providers/page'
import { SettingsWizardView } from '@/app/settings/wizard/SettingsWizardView'
import { ProviderWizard } from '@/components/setup-wizard/ProviderWizard'

jest.mock('@/components/setup-wizard/user-profile', () => ({
  ARCHETYPES: [{ id: 'resident', label: 'The Resident', description: 'd', personality: 'p' }],
  DEFAULT_ARCHETYPE_ID: 'resident',
  createUserProfile: jest.fn(),
}))

jest.mock('@/components/setup-wizard/ProviderWizard', () => ({
  ProviderWizard: jest.fn(() => null),
}))
jest.mock('@/components/workspace/useWorkspaceNavigate', () => ({
  useWorkspaceNavigate: () => jest.fn(),
}))
jest.mock('@/components/workspace/useCloseSelfTab', () => ({
  useCloseSelfTab: () => jest.fn(),
}))

describe('first-run step line', () => {
  it('passes step 3 from the first-run providers page and no step from the Settings wizard', () => {
    const wizard = jest.mocked(ProviderWizard)
    wizard.mockClear()
    render(<ProviderSetupPage />)
    expect(wizard.mock.calls[0][0]).toMatchObject({ mode: 'setup', firstRunStep: 3 })

    wizard.mockClear()
    render(<SettingsWizardView />)
    expect(wizard.mock.calls[0][0]).toMatchObject({ mode: 'settings' })
    expect(wizard.mock.calls[0][0].firstRunStep).toBeUndefined()
  })

  it('counts the profile page as step 2 of 3', () => {
    render(<ProfileSetupPage />)
    expect(screen.getByText('Step 2 of 3')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Set Up Your Profile' })).toBeTruthy()
  })

  it('draws step 3 of 3 in the wizard layout when given, and nothing when not', () => {
    const { unmount } = render(
      <WizardLayout currentStep="providers" title="Choose Your Providers" firstRunStep={3}>
        <p>body</p>
      </WizardLayout>
    )
    expect(screen.getByText('Step 3 of 3')).toBeTruthy()
    unmount()

    render(
      <WizardLayout currentStep="providers" title="Choose Your Providers">
        <p>body</p>
      </WizardLayout>
    )
    expect(screen.queryByText(/^Step \d of 3$/)).toBeNull()
  })
})
