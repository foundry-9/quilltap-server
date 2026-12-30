/**
 * The theme browser's search over name, description, tags and author.
 */

import { filterRegistryThemes, type RegistryTheme } from '@/lib/ui/theme/registry-browser'

const theme = (id: string, over: Partial<RegistryTheme>) => ({ id, name: id, ...over }) as RegistryTheme

const themes = [
  theme('one', { name: 'Midnight Ink' }),
  theme('two', { description: 'A SEASIDE palette' }),
  theme('three', { tags: ['warm', 'Art Deco'] }),
  theme('four', { author: 'Imogen Vale' }),
]
const find = (query: string) => filterRegistryThemes(themes, query).map((t) => t.id)

describe('filterRegistryThemes', () => {
  it.each([
    ['midnight', ['one']],
    ['seaside', ['two']],
    ['DECO', ['three']],
    ['vale', ['four']],
    [' vale ', ['four']],
    ['zzz', []],
  ])('finds %j', (query, ids) => {
    expect(find(query)).toEqual(ids)
  })

  it('lists everything for a blank search', () => {
    expect(find('')).toEqual(['one', 'two', 'three', 'four'])
    expect(find('   ')).toEqual(['one', 'two', 'three', 'four'])
  })

  it('finds a theme whose author is an object { name } (#1446)', () => {
    const withObj = [
      ...themes,
      theme('five', { author: { name: 'Maker' } as unknown as string }),
    ]
    expect(filterRegistryThemes(withObj, 'maker').map((t) => t.id)).toEqual(['five'])
  })
})
