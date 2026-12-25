/** Dialog routing where there is no DOM: every answer is “the window”. */

import {
  dialogHostOf,
  dialogOf,
  imperativeDialogContainer,
  paneOfElement,
  paneOfFocus,
  windowLayerOpen,
} from '@/lib/ui/dialog-routing'

describe('dialog routing without a DOM', () => {
  it('answers “the window”', () => {
    const node = {} as Node
    expect(paneOfElement(node)).toBeNull()
    expect(dialogHostOf(node)).toBeNull()
    expect(dialogOf(node)).toBeNull()
    expect(paneOfFocus()).toBeNull()
    expect(windowLayerOpen()).toBe(false)
    expect(imperativeDialogContainer()).toBeNull()
  })
})
