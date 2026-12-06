/**
 * A deep link into a workspace tab that is already drilled into an entry swaps
 * the tab payload (`initialProjectId` / `initialGroupId` / `initialStoreId`),
 * and `useInTabDrilldown` follows it into the new entry. The detail view must
 * remount for the new id: a reused instance keeps the previous entry's
 * `useDraft` draft (so Save would PUT project A's edits to project B) and any
 * `useState(initial)` dialog state.
 *
 * The lazy detail views are replaced by a probe that remembers the id it was
 * mounted with; a remount shows the new id, a reused instance the old one.
 */

import React from 'react'
import { render, screen } from '@testing-library/react'
import { ProsperoView } from '@/app/prospero/ProsperoView'
import { ScriptoriumView } from '@/app/scriptorium/ScriptoriumView'
import { AuroraView } from '@/app/aurora/AuroraView'

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => {
    const ReactLib = require('react')
    return function MockDetailProbe(props: Record<string, unknown>) {
      const id = (props.projectId ?? props.groupId ?? props.storeId ?? props.characterId) as string
      const [mountedWith] = ReactLib.useState(id)
      return ReactLib.createElement('div', { 'data-testid': 'probe' }, `mounted:${mountedWith} current:${id}`)
    }
  },
}))
jest.mock('@/components/workspace/workspace-tab-context', () => ({
  useWorkspaceTabId: () => 'tab-1',
  useOnTabActivated: () => undefined,
}))
jest.mock('@/components/providers/theme-provider', () => ({
  useSubsystemBackgroundStyle: () => ({}),
}))
jest.mock('@/app/prospero/hooks/useProjects', () => ({
  useProjects: () => ({
    projects: [],
    loading: false,
    error: null,
    fetchProjects: jest.fn(),
    createProject: jest.fn(),
    deleteProject: jest.fn(),
  }),
}))
jest.mock('@/app/scriptorium/hooks/useDocumentStores', () => ({
  useDocumentStores: () => ({
    stores: [],
    loading: false,
    error: null,
    fetchStores: jest.fn(),
    createStore: jest.fn(),
    updateStore: jest.fn(),
    deleteStore: jest.fn(),
    scanStore: jest.fn(),
    convertStore: jest.fn(),
    deconvertStore: jest.fn(),
  }),
}))
jest.mock('@/components/providers/disguises-dialog-provider', () => ({
  useDisguisesDialogOptional: () => null,
}))
jest.mock('@/hooks/useConnectionProfiles', () => ({
  useConnectionProfiles: () => ({ getProfileProvider: () => null }),
}))
jest.mock('@/hooks/useAvatarDisplay', () => ({ useAvatarDisplay: () => ({ style: 'circle' }) }))
jest.mock('@/components/providers/quick-hide-provider', () => ({
  useQuickHide: () => ({ shouldHideByIds: () => false }),
}))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))
jest.mock('@/app/aurora/hooks/useGroups', () => ({
  useGroups: () => ({ groups: [], deleteGroup: jest.fn(), createGroup: jest.fn() }),
}))
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ setQueryData: jest.fn(), invalidateQueries: jest.fn() }),
}))
jest.mock('@/lib/hooks/use-characters-list', () => ({
  useCharactersList: () => ({ data: [], isLoading: false, error: null }),
}))
jest.mock('@/components/workspace/WorkspaceLinkInterceptor', () => ({
  workspaceInPlaceProps: () => ({}),
}))
jest.mock('@/lib/toast', () => ({ showSuccessToast: jest.fn(), showErrorToast: jest.fn() }))

describe('workspace drill-down detail remounts on a deep-link swap', () => {
  it('Prospero remounts the project detail for a new project', () => {
    const { rerender } = render(<ProsperoView initialProjectId="project-a" />)
    expect(screen.getByTestId('probe')).toHaveTextContent('mounted:project-a current:project-a')

    rerender(<ProsperoView initialProjectId="project-b" />)
    expect(screen.getByTestId('probe')).toHaveTextContent('mounted:project-b current:project-b')
  })

  it('Aurora remounts the group detail for a new group', () => {
    const { rerender } = render(<AuroraView initialGroupId="group-a" />)
    expect(screen.getByTestId('probe')).toHaveTextContent('mounted:group-a current:group-a')

    rerender(<AuroraView initialGroupId="group-b" />)
    expect(screen.getByTestId('probe')).toHaveTextContent('mounted:group-b current:group-b')
  })

  it('the Scriptorium remounts the store detail for a new store', () => {
    const { rerender } = render(<ScriptoriumView initialStoreId="store-a" />)
    expect(screen.getByTestId('probe')).toHaveTextContent('mounted:store-a current:store-a')

    rerender(<ScriptoriumView initialStoreId="store-b" />)
    expect(screen.getByTestId('probe')).toHaveTextContent('mounted:store-b current:store-b')
  })
})
