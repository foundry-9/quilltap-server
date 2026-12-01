/**
 * The Run Tool choice table (`fields.ts`) is held to the tools' own input
 * schemas: every tool it names is one the picker lists, and every field path
 * exists in that tool's parameters — so a renamed parameter cannot leave a
 * dead entry (and a field silently back to a blank text box).
 */

import { BUILT_IN_TOOL_PICKER, type ListedToolPickerEntry } from '../../tool-picker'
import { TOOL_FORM_FIELDS, toolFormFields, toolFormLabels } from '../fields'

interface Schema {
  type?: string
  properties?: Record<string, Schema>
  items?: Schema
}

function parametersOf(toolName: string): Schema {
  const entry = BUILT_IN_TOOL_PICKER[toolName] as ListedToolPickerEntry
  return (entry.definition.function.parameters ?? {}) as Schema
}

/** The schema a field path lands on, or null when it lands on nothing. */
function resolvePath(root: Schema, path: string): Schema | null {
  const row = /^([^[.]+)\[\]\.(.+)$/.exec(path)
  if (row) {
    const list = root.properties?.[row[1]]
    return list?.type === 'array' ? list.items?.properties?.[row[2]] ?? null : null
  }
  return root.properties?.[path] ?? null
}

describe('TOOL_FORM_FIELDS', () => {
  it('names only tools the picker lists', () => {
    for (const toolName of Object.keys(TOOL_FORM_FIELDS)) {
      expect({ toolName, listed: BUILT_IN_TOOL_PICKER[toolName]?.listed }).toEqual({ toolName, listed: true })
    }
  })

  it('every field path exists in the tool\'s own parameters', () => {
    const dead: string[] = []
    for (const [toolName, fields] of Object.entries(TOOL_FORM_FIELDS)) {
      const parameters = parametersOf(toolName)
      for (const path of Object.keys(fields)) {
        if (!resolvePath(parameters, path)) dead.push(`${toolName}.${path}`)
      }
    }
    expect(dead).toEqual([])
  })

  it('every field a list depends on is a parameter of the same tool', () => {
    const dead: string[] = []
    for (const [toolName, fields] of Object.entries(TOOL_FORM_FIELDS)) {
      const parameters = parametersOf(toolName)
      for (const [path, field] of Object.entries(fields)) {
        const needs =
          field.source === 'files'
            ? [field.storeField, field.scopeField]
            : field.source === 'statePaths'
              ? [field.contextField, field.groupField]
              : []
        for (const need of needs) {
          if (need && !parameters.properties?.[need]) dead.push(`${toolName}.${path} → ${need}`)
        }
      }
    }
    expect(dead).toEqual([])
  })

  it('the tool the request began with picks from lists', () => {
    expect(toolFormFields('inventory_give')).toMatchObject({
      ref: { source: 'inventory', which: 'givable' },
      to: { source: 'cast' },
    })
    expect(toolFormLabels('inventory_give')).toEqual({ ref: 'Object', to: 'Give to' })
  })

  it('answers nothing for a tool it does not know (a plugin\'s, or an object key)', () => {
    expect(toolFormFields('some_plugin_tool')).toEqual({})
    expect(toolFormFields('constructor')).toEqual({})
    expect(toolFormFields('toString')).toEqual({})
  })
})
