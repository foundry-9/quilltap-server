/** Where each tier of state is read, saved and reset. */

import { queryKeys } from '@/lib/query/keys'
import { endpointConfig } from '@/lib/ui/state-editor'

describe('endpointConfig', () => {
  it.each([
    ['chat', 'chats', 'Chat', queryKeys.chats.state('e1')],
    ['project', 'projects', 'Project', queryKeys.projects.state('e1')],
    ['group', 'groups', 'Group', queryKeys.groups.state('e1')],
  ] as const)('wires the %s tier', (type, route, label, queryKey) => {
    expect(endpointConfig(type, 'e1')).toEqual({
      queryKey,
      getUrl: `/api/v1/${route}/e1?action=get-state`,
      setUrl: `/api/v1/${route}/e1?action=set-state`,
      resetUrl: `/api/v1/${route}/e1?action=reset-state`,
      label,
    })
  })

  it('wires General to its one address', () => {
    const url = '/api/v1/settings/general-state'
    expect(endpointConfig('general', '')).toEqual({
      queryKey: queryKeys.settings.generalState,
      getUrl: url,
      setUrl: url,
      resetUrl: url,
      label: 'General',
    })
  })
})
