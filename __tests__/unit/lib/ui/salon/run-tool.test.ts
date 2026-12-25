/** A tool's parameters as the Run Tool form can draw them. */

import { parameterSchema } from '@/lib/ui/salon/run-tool'
import type { AvailableTool } from '@/lib/api/contract/responses/tools'

const tool = (parameters: unknown) => ({ name: 't', parameters }) as unknown as AvailableTool

describe('parameterSchema', () => {
  it('gives the schema of a tool with parameters', () => {
    const schema = { type: 'object', properties: { q: { type: 'string' } } }
    expect(parameterSchema(tool(schema))).toEqual(schema)
  })

  it.each([
    ['no tool', null],
    ['no parameters', tool(undefined)],
    ['parameters that are no object', tool('q')],
    ['no properties', tool({ type: 'object' })],
    ['properties that are no object', tool({ properties: 'q' })],
    ['empty properties', tool({ properties: {} })],
  ])('is null for %s', (_name, value) => {
    expect(parameterSchema(value)).toBeNull()
  })
})
