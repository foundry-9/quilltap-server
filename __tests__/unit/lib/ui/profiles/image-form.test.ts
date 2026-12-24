/**
 * The image profile's form: what a draft opens with, for a saved profile, a
 * provider's card or neither, and how options and LoRA adapters are written.
 */

import {
  builtInModels,
  imageLoras,
  openingImageDraft,
  withImageLoras,
  withImageParameter,
  type ImageProviderRow,
} from '@/lib/ui/profiles/image-form'

const providers: ImageProviderRow[] = [
  {
    name: 'GOOGLE',
    legacyNames: ['GOOGLE_IMAGEN'],
    kinds: ['chat', 'image'],
    imageModels: [{ id: 'imagen-4' }, { id: 'imagen-3' }],
    configRequirements: { requiresApiKey: true },
  },
  { name: 'OPENAI', kinds: ['image'], imageModels: [{ id: 'dall-e-3' }], configRequirements: { requiresApiKey: true } },
  { name: 'DARKROOM', kinds: ['image'], configRequirements: { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:7860' } },
] as any

const keys = [
  { id: 'k-google', label: 'g', provider: 'GOOGLE' },
  { id: 'k-openai', label: 'o', provider: 'OPENAI' },
] as any

describe('builtInModels', () => {
  it("lists the provider's own, by a legacy name too, and none for an unknown one", () => {
    expect(builtInModels(providers, 'GOOGLE_IMAGEN')).toEqual(['imagen-4', 'imagen-3'])
    expect(builtInModels(providers, 'DARKROOM')).toHaveLength(0)
    expect(builtInModels(providers, 'NOBODY')).toEqual([])
  })
})

describe('openingImageDraft', () => {
  it('opens a saved profile as it is, a legacy provider under its present name', () => {
    const profile = {
      name: 'Portraits',
      provider: 'GOOGLE_IMAGEN',
      apiKeyId: 'k-google',
      baseUrl: 'http://x',
      modelName: 'imagen-3',
      parameters: { quality: 'hd' },
      isDefault: true,
      isDangerousCompatible: true,
    }
    expect(openingImageDraft(profile as any, 'OPENAI', providers, keys)).toEqual({ ...profile, provider: 'GOOGLE' })
  })

  it('reads the gaps of a saved profile as empty, and keeps an unknown provider', () => {
    expect(openingImageDraft({ name: 'Old', provider: 'GONE' } as any, undefined, providers, keys)).toEqual({
      name: 'Old',
      provider: 'GONE',
      apiKeyId: '',
      baseUrl: '',
      modelName: '',
      parameters: {},
      isDefault: false,
      isDangerousCompatible: false,
    })
  })

  it('opens a new profile on OpenAI and DALL-E 3, with the only key when it needs one', () => {
    expect(openingImageDraft(null, undefined, providers, keys)).toEqual({
      name: '',
      provider: 'OPENAI',
      apiKeyId: 'k-openai',
      baseUrl: '',
      modelName: 'dall-e-3',
      parameters: {},
      isDefault: false,
      isDangerousCompatible: false,
    })
  })

  it("opens on a card's provider with its first model and its key", () => {
    expect(openingImageDraft(null, 'GOOGLE_IMAGEN', providers, keys)).toMatchObject({
      provider: 'GOOGLE',
      modelName: 'imagen-4',
      apiKeyId: 'k-google',
    })
  })

  it("fills the card's provider's address, and keeps a name the catalogue lacks", () => {
    expect(openingImageDraft(null, 'DARKROOM', providers, keys)).toMatchObject({
      modelName: '',
      baseUrl: 'http://localhost:7860',
      apiKeyId: '',
    })
    expect(openingImageDraft(null, 'UNLISTED', providers, keys)).toMatchObject({ provider: 'UNLISTED', modelName: '' })
  })

  it('takes an optional key only when opened from the card', () => {
    const optional = [{ name: 'OPENAI', kinds: ['image'], configRequirements: { requiresApiKey: false, acceptsApiKey: true } }] as any
    const own = [keys[1]]
    expect(openingImageDraft(null, undefined, optional, own).apiKeyId).toBe('')
    expect(openingImageDraft(null, 'OPENAI', optional, own).apiKeyId).toBe('k-openai')
  })
})

describe('withImageParameter', () => {
  const parameters = { quality: 'hd', steps: 4 }

  it('sets a key, keeping false and zero', () => {
    expect(withImageParameter(parameters, 'seed', 0)).toEqual({ ...parameters, seed: 0 })
    expect(withImageParameter(parameters, 'steps', false)).toEqual({ quality: 'hd', steps: false })
    expect(parameters).toEqual({ quality: 'hd', steps: 4 })
  })

  it.each(['', undefined])('unsets a key given %j', (value) => {
    expect(withImageParameter(parameters, 'quality', value)).toStrictEqual({ steps: 4 })
    expect(parameters.quality).toBe('hd')
  })
})

describe('LoRA adapters', () => {
  const lora = { path: 'brass.safetensors', scale: 0.8 } as any

  it('reads the list, or none from anything else', () => {
    expect(imageLoras({ loras: [lora] })).toEqual([lora])
    expect(imageLoras({ loras: 'brass' })).toEqual([])
    expect(imageLoras({})).toEqual([])
    expect(imageLoras(undefined)).toEqual([])
  })

  it('replaces the list, and leaves no key when it is empty', () => {
    const parameters = { quality: 'hd', loras: [lora] }
    const other = { ...lora, scale: 1 }
    expect(withImageLoras(parameters, [other])).toEqual({ quality: 'hd', loras: [other] })
    expect(withImageLoras(parameters, [])).toStrictEqual({ quality: 'hd' })
    expect(parameters.loras).toEqual([lora])
  })
})
