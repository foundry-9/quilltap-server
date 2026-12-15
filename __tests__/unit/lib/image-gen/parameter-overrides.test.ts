/**
 * One generation's options over a profile's (#592).
 */

import { applyParameterOverrides } from '@/lib/image-gen/parameter-overrides'

describe('applyParameterOverrides', () => {
  it('lays the overrides over the stored values and leaves the stored object alone', () => {
    const stored = { size: '1024x1024', quality: 'standard' }
    expect(applyParameterOverrides(stored, { quality: 'hd', background: 'transparent' }))
      .toEqual({ size: '1024x1024', quality: 'hd', background: 'transparent' })
    expect(stored).toEqual({ size: '1024x1024', quality: 'standard' })
  })

  it('null or an empty string clears a value for the call; undefined leaves it', () => {
    expect(applyParameterOverrides({ style: 'vivid', size: 'a' }, { style: null, size: undefined }))
      .toEqual({ size: 'a' })
    expect(applyParameterOverrides({ negativePrompt: 'blur' }, { negativePrompt: '' })).toEqual({})
  })

  it('never touches the adapters, the model, the prompt or the count', () => {
    const loras = [{ source: 'x' }]
    expect(applyParameterOverrides({ loras, model: 'm' }, { loras: [], model: 'other', prompt: 'p', n: 4 }))
      .toEqual({ loras, model: 'm' })
  })

  it('takes missing inputs as empty', () => {
    expect(applyParameterOverrides(null, undefined)).toEqual({})
  })
})
