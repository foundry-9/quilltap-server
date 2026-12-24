/**
 * `HOME_HOOKS` (`lib/themes/hooks/home`).
 */

import { HOME_HOOKS } from '@/lib/themes/hooks/home'

describe('HomeView with a dynamic background', () => {

  it('catalogues qt-homepage-backdrop as a state of the home container hook', () => {
    const states = HOME_HOOKS.flatMap((hook) => hook.states ?? [])
    expect(states).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'class', className: 'qt-homepage-backdrop' })]),
    )
  })
})
