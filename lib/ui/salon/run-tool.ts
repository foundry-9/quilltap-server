/**
 * What the Run Tool dialog knows of a tool: its category's heading, and its
 * parameters as a form can draw them. Pure; both UIs' dialogs read it (5.0 port).
 *
 * @module lib/ui/salon/run-tool
 */

import type { AvailableTool } from '@/lib/api/contract/responses/tools'
import type { ObjectSchema } from './run-tool-schema'

/** Category display info */
export const CATEGORY_INFO: Record<string, { label: string; icon: string }> = {
  media: { label: 'Media', icon: '🎨' },
  memory: { label: 'Memory', icon: '🧠' },
  search: { label: 'Search', icon: '🔍' },
  project: { label: 'Project', icon: '📋' },
  files: { label: 'Files', icon: '📁' },
  help: { label: 'Help', icon: '📖' },
  utility: { label: 'Utility', icon: '🔧' },
  pascal: { label: "Pascal's Custom Tools", icon: '🎲' },
  shell: { label: 'Shell', icon: '💻' },
  plugin: { label: 'Plugin', icon: '🔌' },
  wardrobe: { label: 'Wardrobe', icon: '👗' },
  inventory: { label: 'Inventory', icon: '🎒' },
  documents: { label: 'Documents', icon: '📄' },
  photos: { label: 'Photos', icon: '🖼️' },
  log: { label: 'Log', icon: '📓' },
}

/** The tool's parameters as an object schema, or null when it declares none. */
export function parameterSchema(tool: AvailableTool | null): ObjectSchema | null {
  const params = tool?.parameters as { properties?: unknown } | undefined
  if (!params || typeof params !== 'object' || !params.properties || typeof params.properties !== 'object') return null
  return Object.keys(params.properties as Record<string, unknown>).length > 0 ? (params as ObjectSchema) : null
}
