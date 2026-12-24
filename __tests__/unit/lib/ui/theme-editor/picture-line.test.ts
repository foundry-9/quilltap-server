/**
 * `DESCRIBED_LINE`, `NO_MODEL_LINE`, `pictureLine`
 * (`lib/ui/theme-editor/picture-line`).
 */

import { DESCRIBED_LINE, NO_MODEL_LINE, pictureLine } from '@/lib/ui/theme-editor/picture-line'

const quillEye = { profileId: 'cloud-1', name: 'Quill Eye (OpenAI)', sameProviderAsConversation: false }
const lamplighter = { profileId: 'cloud-2', name: 'Lamplighter (OpenAI)', sameProviderAsConversation: false }

describe('pictureLine', () => {
  it('says nothing when the model can see, or before the route is known', () => {
    expect(pictureLine({ kind: 'sees' }, null)).toBeNull()
    expect(pictureLine(undefined, null)).toBeNull()
  })

  it('says the model gets a description, naming a describer on another provider', () => {
    expect(pictureLine({ kind: 'described', describer: quillEye }, null)).toBe(`${DESCRIBED_LINE} Described by Quill Eye (OpenAI).`)
    expect(pictureLine({ kind: 'described', describer: { ...quillEye, sameProviderAsConversation: true } }, null)).toBe(DESCRIBED_LINE)
  })

  it('says no model can read pictures', () => {
    expect(pictureLine({ kind: 'none' }, null)).toBe(NO_MODEL_LINE)
    expect(NO_MODEL_LINE).toBe('No model here can read pictures. Describe what you see.')
  })

  it('names who failed and who is next, and drops the offer when no one is left', () => {
    expect(pictureLine({ kind: 'described', describer: lamplighter }, 'Quill Eye (OpenAI)')).toBe(
      "Quill Eye (OpenAI) couldn't describe your picture. We won't send your picture to Lamplighter (OpenAI) unless you choose Send again. You can also remove the picture.",
    )
    const exhausted = pictureLine({ kind: 'none' }, 'Lamplighter (OpenAI)')
    expect(exhausted).toMatch(/^Lamplighter \(OpenAI\) couldn't describe your picture/)
    expect(exhausted).toMatch(/could not be described/)
    expect(exhausted).not.toMatch(/unless you choose Send again/)
  })
})
