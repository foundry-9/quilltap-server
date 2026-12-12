/**
 * The image profile body's options area (`ImageProfileFields`): the
 * provider plugin's options schema for the model, drawn by the shared
 * `ProviderOptionsPanel`, and nothing else. The hand-written per-provider
 * panel is gone (profile-kernel spec §6 Phase 12): a plugin that declares no
 * options shows none, and a failed read says so with Retry rather than
 * falling back to a host-kept list.
 */

import React from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { ImageProfileFields } from '@/components/profiles/ImageProfileFields'

jest.mock('@/components/image-profiles/LoraListEditor', () => ({ LoraListEditor: () => null }))

const GOOGLE_SCHEMA = {
  groups: [
    {
      title: 'Google Image Options',
      fields: [
        {
          key: 'aspectRatio',
          label: 'Default Aspect Ratio',
          type: 'enum',
          default: '1:1',
          enumValues: [
            { value: '1:1', label: 'Square (1:1)' },
            { value: '16:9', label: 'Landscape (16:9)' },
          ],
        },
      ],
    },
  ],
}

let mockSchemaAnswers: Array<{ status: number; body: unknown }>

beforeEach(() => {
  mockSchemaAnswers = []
  global.fetch = jest.fn(async (url: string) => {
    if (!String(url).includes('action=options-schema')) throw new Error(`unexpected request ${url}`)
    const next = mockSchemaAnswers.shift() ?? { status: 200, body: { optionsSchema: null, loraSupport: null } }
    return {
      ok: next.status < 400,
      status: next.status,
      statusText: next.status < 400 ? 'OK' : 'Error',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => next.body,
      text: async () => JSON.stringify(next.body),
    }
  }) as unknown as typeof fetch
})

function renderFields(provider: string, parameters: Record<string, unknown> = {}) {
  const onParametersChange = jest.fn()
  renderWithQuery(
    <ImageProfileFields
      provider={provider}
      modelName="model-1"
      parameters={parameters}
      isDangerousCompatible={false}
      availableModels={['model-1']}
      onParametersChange={onParametersChange}
      onDangerousCompatibleChange={jest.fn()}
    />,
  )
  return { onParametersChange }
}

it("draws the plugin's options and shows a stored value", async () => {
  mockSchemaAnswers.push({ status: 200, body: { optionsSchema: GOOGLE_SCHEMA, loraSupport: null } })
  const { onParametersChange } = renderFields('GOOGLE', { aspectRatio: '16:9' })
  const select = await screen.findByLabelText('Default Aspect Ratio', {}, { timeout: 4000 })
  expect((select as HTMLSelectElement).value).toBe('16:9')
  expect(within(select).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['1:1', '16:9'])

  await userEvent.selectOptions(select, '1:1')
  expect(onParametersChange).toHaveBeenLastCalledWith({ aspectRatio: '1:1' })
})

it('shows no options for a provider whose plugin declares none', async () => {
  renderFields('GROK_LIKE')
  await waitFor(() => expect(global.fetch).toHaveBeenCalled(), { timeout: 4000 })
  // The uncensored box is the only control left.
  await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(1), { timeout: 4000 })
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText(/Image Parameters/)).toBeNull()
})

it('says so when the options cannot be read, and Retry asks again', async () => {
  mockSchemaAnswers.push({ status: 500, body: { error: 'boom' } })
  mockSchemaAnswers.push({ status: 200, body: { optionsSchema: GOOGLE_SCHEMA, loraSupport: null } })
  renderFields('GOOGLE')
  expect(
    await screen.findByText(/^The provider's bill of image options could not be fetched \(/, {}, { timeout: 4000 }),
  ).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByLabelText('Default Aspect Ratio', {}, { timeout: 4000 })).toBeInTheDocument()
})
