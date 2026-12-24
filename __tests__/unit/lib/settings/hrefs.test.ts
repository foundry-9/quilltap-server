/** The addresses into the Settings page. */

import {
  settingsCardHref,
  settingsGroupHref,
  settingsPersonaHref,
  settingsSearchHref,
  tasksQueueHref,
} from '@/lib/settings/hrefs'

describe('settings addresses', () => {
  it('opens a group, a card or a persona', () => {
    expect(settingsGroupHref('system')).toBe('/settings?group=system')
    expect(settingsCardHref('api-keys')).toBe('/settings?section=api-keys')
    expect(settingsPersonaHref('lantern')).toBe('/settings?persona=lantern')
  })

  it('encodes a search', () => {
    expect(settingsSearchHref('keys & tokens')).toBe('/settings?q=keys%20%26%20tokens')
  })

  it('opens the Tasks Queue, filtered when a kind is given', () => {
    expect(tasksQueueHref()).toBe('/settings?section=tasks-queue')
    expect(tasksQueueHref('memory')).toBe('/settings?section=tasks-queue&kind=memory')
  })
})
