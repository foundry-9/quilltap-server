/**
 * The one reading of an avatar's picture source into an address.
 */

import { getAvatarSrc } from '@/lib/ui/avatar'

describe('getAvatarSrc', () => {
  it('roots a bare path', () => {
    expect(getAvatarSrc('pictures/a.webp')).toBe('/pictures/a.webp')
    expect(getAvatarSrc('/pictures/a.webp')).toBe('/pictures/a.webp')
  })

  it("prefers a default image's url over its file path, over the avatar url", () => {
    expect(
      getAvatarSrc({ defaultImage: { filepath: 'files/a.webp', url: '/api/v1/files/1' }, avatarUrl: '/x.png' }),
    ).toBe('/api/v1/files/1')
    expect(getAvatarSrc({ defaultImage: { filepath: 'files/a.webp', url: null }, avatarUrl: '/x.png' })).toBe(
      '/files/a.webp',
    )
    expect(getAvatarSrc({ defaultImage: { filepath: '/files/a.webp' } })).toBe('/files/a.webp')
    expect(getAvatarSrc({ defaultImage: { filepath: 'ignored', url: 'files/b.webp' } })).toBe('/files/b.webp')
  })

  it('takes the avatar url as it stands when there is no default image', () => {
    expect(getAvatarSrc({ defaultImage: null, avatarUrl: 'https://example.test/a.png' })).toBe(
      'https://example.test/a.png',
    )
  })

  it('leaves an absolute address as it stands', () => {
    for (const url of ['https://example.test/a.png', 'data:image/png;base64,AAAA', 'blob:http://localhost/1', '//cdn.example.test/a.png']) {
      expect(getAvatarSrc(url)).toBe(url)
      expect(getAvatarSrc({ defaultImage: { filepath: 'files/a.webp', url } })).toBe(url)
    }
  })

  it('is null when there is no picture', () => {
    for (const src of [null, undefined, '', {}, { avatarUrl: '' }]) {
      expect(getAvatarSrc(src)).toBeNull()
    }
  })
})
