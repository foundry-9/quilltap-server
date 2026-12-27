/** Which rows of a LoRA list a model is sent, and why the others are not. */

import type { ImageLoraSupport } from '@quilltap/plugin-sdk'
import { acceptsLoraSource, loraStandings } from '@/lib/image-gen/lora-standing'

const support = (sourceKinds: string[], maxLoras = 2) => ({ sourceKinds, maxLoras }) as ImageLoraSupport
const URL_SOURCE = 'https://example.test/ink-wash.safetensors'

describe('acceptsLoraSource', () => {
  it.each([
    [URL_SOURCE, ['url'], true],
    ['inkwell/wash-style', ['url'], false],
    ['inkwell/wash-style', ['url', 'hf-repo'], true],
    ['inkwell/wash-style', ['hf-repo'], true],
    [URL_SOURCE, ['hf-repo'], false],
    // A HuggingFace address names a repository.
    ['https://huggingface.co/inkwell/wash-style', ['hf-repo'], true],
    // Where the model fetches the weights itself, only an address of the file will do.
    ['https://huggingface.co/inkwell/wash-style/resolve/main/a.safetensors', ['url'], true],
    ['https://huggingface.co/inkwell/wash-style', ['url'], false],
    ['https://huggingface.co/inkwell/wash-style/blob/main/a.safetensors', ['url'], false],
    ['https://hf.co/inkwell/wash-style', ['url'], false],
    ['http://example.test/ink-wash.safetensors', ['url'], false],
    ['https://', ['url'], false],
    // One that takes a repository as well reads it from the page's address.
    ['https://huggingface.co/inkwell/wash-style', ['url', 'hf-repo'], true],
    // The host cannot judge a provider's own identifiers, or an undeclared list.
    ['style-00417', ['url', 'provider-id'], true],
    ['style-00417', [], true],
  ])('%s against %j: %s', (source, kinds, expected) => {
    expect(acceptsLoraSource(source, support(kinds))).toBe(expected)
  })
})

describe('loraStandings', () => {
  const standings = (sources: string[], of: ImageLoraSupport) => loraStandings(sources.map((source) => ({ source })), of)

  it('gives a wrong-kind row no slot, so a later row still fits', () => {
    expect(standings([URL_SOURCE, 'inkwell/wash-style', URL_SOURCE, URL_SOURCE], support(['url']))).toEqual([
      'sent',
      'wrong-source',
      'sent',
      'over-cap',
    ])
  })

  it('lets a row not yet filled in hold its slot, unflagged', () => {
    expect(standings(['', URL_SOURCE], support(['url'], 1))).toEqual(['sent', 'over-cap'])
  })
})
