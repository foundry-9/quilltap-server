/**
 * The quick Generate Image dialog's choices: what a provider's options offer,
 * what is shown, what the generate request carries, and the previews made of
 * the answer.
 */

import type { ProviderOptionsSchema } from '@quilltap/plugin-sdk'
import {
  INITIAL_PICTURE_OPTIONS,
  offeredPictureChoices,
  pictureRequestBody,
  previewLinkIds,
  previewsOf,
} from '@/lib/ui/image-generation/picture-choices'

const field = (key: string, values: string[]) => ({
  key,
  label: key,
  type: 'enum' as const,
  enumValues: values.map((value) => ({ value, label: `${value || 'model'} label` })),
})
const schema = (...fields: unknown[]) => ({ groups: [{ title: 'Image', fields }] }) as ProviderOptionsSchema

const full = schema(
  field('size', ['', '1024x1024', '1536x1024']),
  field('quality', ['low', 'high']),
  field('style', ['vivid']),
  field('aspectRatio', ['1:1', '16:9']),
)

const offered = (
  s: ProviderOptionsSchema | null,
  options = INITIAL_PICTURE_OPTIONS,
  orientation?: 'portrait',
) => offeredPictureChoices(s, 'model-a', options, orientation)

describe('offeredPictureChoices', () => {
  it('offers two plain sizes and nothing else without a plugin schema', () => {
    const c = offered(null)
    expect(c.sizeChoices.map((s) => s.value)).toEqual(['1024x1024', '512x512'])
    expect(c.size).toBe('1024x1024')
    expect([c.offersQuality, c.offersStyle, c.offersAspectRatio]).toEqual([false, false, false])
  })

  it("offers the plugin's choices with a Default entry that sends nothing", () => {
    const c = offered(full)
    expect(c.sizeChoices.map((s) => s.value)).toEqual(['', '1024x1024', '1536x1024'])
    expect(c.qualityChoices).toEqual([
      { value: '', label: 'Default' },
      { value: 'low', label: 'low label' },
      { value: 'high', label: 'high label' },
    ])
    expect([c.quality, c.style, c.aspectRatio]).toEqual(['', '', ''])
    expect([c.offersQuality, c.offersStyle, c.offersAspectRatio]).toEqual([true, true, true])
  })

  it("keeps the plugin's own empty entry rather than adding another", () => {
    const c = offered(schema(field('quality', ['', 'low'])))
    expect(c.qualityChoices.map((q) => q.label)).toEqual(['model label', 'low label'])
  })

  it('shows what was picked only while the list still offers it', () => {
    const kept = offered(full, { size: '1536x1024', quality: 'high', style: 'vivid', aspectRatio: '16:9' })
    expect([kept.size, kept.quality, kept.style, kept.aspectRatio]).toEqual(['1536x1024', 'high', 'vivid', '16:9'])
    const stale = offered(full, { size: '9x9', quality: 'hd', style: 'natural', aspectRatio: '4:3' })
    expect([stale.size, stale.quality, stale.style, stale.aspectRatio]).toEqual(['1024x1024', '', '', ''])
  })

  it("starts on the first size when the list lacks the usual one", () => {
    expect(offered(schema(field('size', ['256x256', '768x768']))).size).toBe('256x256')
  })

  it('takes no choices from a field that is not a list', () => {
    const c = offered(schema({ ...field('quality', ['low']), type: 'string' }))
    expect(c.offersQuality).toBe(false)
  })

  it('offers no aspect ratio when the shape is fixed', () => {
    expect(offered(full, INITIAL_PICTURE_OPTIONS, 'portrait').offersAspectRatio).toBe(false)
  })

  it('leaves out an option that does not apply to the model', () => {
    const c = offered(schema({ ...field('style', ['vivid']), appliesToModels: ['model-b'] }))
    expect(c.offersStyle).toBe(false)
  })
})

describe('pictureRequestBody', () => {
  const ask = (extra: Partial<Parameters<typeof pictureRequestBody>[0]> = {}) =>
    pictureRequestBody({ prompt: '  a kite  ', profileId: 'p-1', choices: offered(full), ...extra })

  it('sends the trimmed prompt and only what was chosen', () => {
    expect(ask()).toEqual({ prompt: 'a kite', profileId: 'p-1', options: { size: '1024x1024' } })
  })

  it('sends a count only above one', () => {
    expect(ask({ count: 1 }).options).not.toHaveProperty('n')
    expect(ask({ count: 3 }).options.n).toBe(3)
  })

  it('sends the chosen quality, style and aspect ratio', () => {
    const choices = offered(full, { quality: 'high', style: 'vivid', aspectRatio: '16:9' })
    expect(ask({ choices }).options).toEqual({ size: '1024x1024', quality: 'high', style: 'vivid', aspectRatio: '16:9' })
  })

  it('sends a fixed orientation instead of a size', () => {
    expect(ask({ orientation: 'portrait' }).options).toEqual({ orientation: 'portrait' })
  })

  it('sends no size when the choice is the model default', () => {
    expect(ask({ choices: offered(full, { size: '' }) }).options).toEqual({})
  })

  it('sends nothing for an option that is not offered', () => {
    const choices = { ...offered(null), quality: 'high', style: 'vivid', aspectRatio: '1:1' }
    expect(ask({ choices }).options).toEqual({ size: '1024x1024' })
  })

  it('tags the picture only when both the kind and the id are given', () => {
    expect(ask({ contextType: 'CHAT', contextId: 'c-1' }).tags).toEqual([{ tagType: 'CHAT', tagId: 'c-1' }])
    expect(ask({ contextType: 'CHAT' })).not.toHaveProperty('tags')
    expect(ask({ contextId: 'c-1' })).not.toHaveProperty('tags')
  })
})

describe('previews', () => {
  const previews = previewsOf([
    { id: 'link-1', url: 'data:a', mimeType: 'image/png', revisedPrompt: 'a red kite' },
    { mimeType: 'image/webp' },
  ])

  it('numbers a picture with no id', () => {
    expect(previews).toEqual([
      { id: 'link-1', data: 'data:a', mimeType: 'image/png', revisedPrompt: 'a red kite' },
      { id: 'preview-1', data: '', mimeType: 'image/webp', revisedPrompt: undefined },
    ])
  })

  it('gives no link id for a numbered preview', () => {
    expect(previewLinkIds(previews)).toEqual(['link-1'])
  })
})
