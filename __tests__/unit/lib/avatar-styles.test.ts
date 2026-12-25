/** Avatar classes by display mode and size: circular is square and round, rectangular is taller than wide. */

import { getAvatarClasses, type AvatarSize } from '@/lib/avatar-styles'
import { AVATAR_STYLES } from '@/lib/ui/settings/chat-settings-options'

const words = (s: string) => s.split(' ')

describe('getAvatarClasses', () => {
  it.each<[AvatarSize, string, string, string]>([
    ['xs', 'w-8', 'h-8', 'text-xs'],
    ['sm', 'w-10', 'h-10', 'text-sm'],
    ['md', 'w-12', 'h-12', 'text-lg'],
    ['lg', 'w-20', 'h-20', 'text-3xl'],
    ['xl', 'w-32', 'h-32', 'text-5xl'],
  ])('draws %s circular as a round square', (size, w, h, text) => {
    const c = getAvatarClasses('CIRCULAR', size)
    for (const cls of [c.wrapperClass, c.imageClass]) {
      expect(words(cls)).toEqual(expect.arrayContaining([w, h, 'rounded-full']))
    }
    expect(words(c.imageClass)).toContain('object-cover')
    expect(words(c.fallbackClass)).toContain(text)
  })

  it.each<[AvatarSize, string, string]>([
    ['xs', 'w-8', 'h-10'],
    ['sm', 'w-10', 'h-12'],
    ['md', 'w-12', 'h-15'],
    ['lg', 'w-20', 'h-25'],
    ['xl', 'w-32', 'h-40'],
  ])('draws %s rectangular 4:5 with no rounding', (size, w, h) => {
    const c = getAvatarClasses('RECTANGULAR', size)
    for (const cls of [c.wrapperClass, c.imageClass]) {
      expect(words(cls)).toEqual(expect.arrayContaining([w, h]))
      expect(words(cls)).not.toContain('rounded-full')
    }
    expect(words(c.imageClass)).toContain('object-cover')
  })

  it('is offered in Settings by the shape it draws', () => {
    const offered = AVATAR_STYLES.find((style) => style.value === 'RECTANGULAR')!
    for (const text of [offered.label, offered.description]) {
      expect(text).toContain('4:5')
      expect(text).not.toContain('5:4')
    }
  })

  it('is medium when no size is given', () => {
    expect(getAvatarClasses('CIRCULAR')).toEqual(getAvatarClasses('CIRCULAR', 'md'))
  })
})
