/**
 * @jest-environment node
 *
 * Google, Grok and Z.AI describe their image-profile options with
 * `image.getOptionsSchema` (refactor-4-17-first-party-plugins.md §6 Phase 10),
 * built from the fields the host's hand-written panel
 * (`components/image-profiles/ImageProfileParameters.tsx`, deleted in the
 * profile-kernel spec's Phase 12) rendered for them. Each schema is held here
 * to what that panel drew: the same storage keys, labels, choices, captions
 * and the value shown when nothing is stored.
 */

import type { ProviderOptionsSchema, ProviderPlugin } from '@quilltap/plugin-sdk'
import { plugin as google } from '@/plugins/dist/qtap-plugin-google/index'
import { plugin as grok } from '@/plugins/dist/qtap-plugin-grok/index'
import { plugin as zai } from '@/plugins/dist/qtap-plugin-z-ai/index'

function schemaOf(plugin: ProviderPlugin, modelName?: string): ProviderOptionsSchema {
  const schema = plugin.image?.getOptionsSchema?.({ modelName })
  if (!schema) throw new Error(`${plugin.metadata.providerName} has no image options schema`)
  return schema
}

describe('Google', () => {
  it('offers the default aspect ratio and the default negative prompt, as the panel did', () => {
    const [group, ...rest] = schemaOf(google).groups
    expect(rest).toEqual([])
    expect(group.fields).toEqual([
      {
        key: 'aspectRatio',
        label: 'Default Aspect Ratio',
        type: 'enum',
        default: '1:1',
        helpText: 'Default aspect ratio for image generation',
        enumValues: [
          { value: '1:1', label: 'Square (1:1)' },
          { value: '16:9', label: 'Landscape (16:9)' },
          { value: '9:16', label: 'Portrait (9:16)' },
          { value: '4:3', label: 'Standard (4:3)' },
          { value: '3:2', label: 'Photo (3:2)' },
        ],
      },
      {
        key: 'negativePrompt',
        label: 'Default Negative Prompt',
        type: 'string',
        helpText: 'Things to avoid in generated images',
      },
    ])
  })

  it('answers the same schema whatever the model', () => {
    expect(schemaOf(google, 'imagen-4')).toEqual(schemaOf(google, 'gemini-2.5-flash-image'))
  })
})

describe('Z.AI', () => {
  it('offers the default size with the recommended sizes, as the panel did', () => {
    const [group, ...rest] = schemaOf(zai).groups
    expect(rest).toEqual([])
    expect(group.fields).toEqual([
      {
        key: 'size',
        label: 'Default Size',
        type: 'enum',
        default: '1024x1024',
        helpText: "Z.AI's recommended sizes for CogView and GLM-Image",
        enumValues: [
          { value: '1024x1024', label: 'Square (1024x1024)' },
          { value: '1280x1280', label: 'Square (1280x1280)' },
          { value: '1568x1056', label: 'Landscape (1568x1056)' },
          { value: '1664x928', label: 'Wide (1664x928)' },
          { value: '1472x1104', label: 'Landscape (1472x1104)' },
          { value: '1056x1568', label: 'Portrait (1056x1568)' },
          { value: '928x1664', label: 'Tall (928x1664)' },
          { value: '1104x1472', label: 'Portrait (1104x1472)' },
        ],
      },
    ])
  })

  it('offers only sizes its constraints list', () => {
    const sizes = schemaOf(zai).groups[0].fields[0].enumValues?.map((v) => v.value) ?? []
    expect([...sizes].sort()).toEqual([...(zai.image?.getConstraints?.().supportedSizes ?? [])].sort())
  })
})

describe('Grok', () => {
  it('offers no field and says why, as the panel did', () => {
    expect(schemaOf(grok).groups).toEqual([
      {
        title: 'Grok Image Options',
        helpText:
          'Grok supports basic text-to-image generation with minimal parameters. Configuration is handled through the main prompt.',
        fields: [],
      },
    ])
  })
})

describe('the storage keys', () => {
  it('are the ones the host lifts onto ImageGenParams, so stored profiles keep working', () => {
    const keys = [google, grok, zai].flatMap((p) => schemaOf(p).groups.flatMap((g) => g.fields.map((f) => f.key)))
    expect(keys.sort()).toEqual(['aspectRatio', 'negativePrompt', 'size'])
  })
})
