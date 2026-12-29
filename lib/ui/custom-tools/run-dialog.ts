/**
 * What the custom-tool dialog reads and says: Pascal's roster and its presets as
 * the server answers them, a roster entry's identity, and the rows of the panel
 * that names what a tool quotes. Pure.
 *
 * @module lib/ui/custom-tools/run-dialog
 */

import type { CustomToolParameterSpec } from './params-form'

/** A single declared parameter of a custom-tool definition. */
export type CustomToolParameter = CustomToolParameterSpec

/**
 * What a tool actually quotes. Mirrors `ToolVocabulary` on the server
 * (`lib/pascal/tool-vocabulary.ts`) — every field is an occurrence, not an
 * availability, so a tool that rolls dice but never writes `{{dice}}` reports
 * `dice: false`.
 */
export interface CustomToolReferences {
  /** The tool quotes `{{value}}`. */
  value: boolean
  /** The tool quotes `{{roll}}`. */
  roll: boolean
  /** The tool quotes `{{dice}}`. */
  dice: boolean
  /** The tool quotes `{{llm}}`. */
  llm: boolean
  /** Declared parameters the tool quotes as `{{params.name}}`. */
  params: string[]
  /** Keys of the invoking character's `metadata.json` this tool reads. */
  metadata: string[]
  /** Paths into the merged persistent state this tool reads. */
  state: string[]
  /** State paths this tool's effects may WRITE. Absent on rosters from an older server. */
  stateWrites?: string[]
  /** Metadata keys this tool's effects may WRITE on the rolling character. Absent on older servers. */
  metadataWrites?: string[]
  /**
   * Progression IDS this tool reads — ids rather than `<id>.<field>` keys, so
   * the panel says "consults your cannon" and never edges toward the odds the
   * roster deliberately withholds. Absent on older servers.
   */
  progress?: string[]
  /** Progression ids this tool's effects may WRITE. Absent on older servers. */
  progressWrites?: string[]
  /** The tool quotes `{{now}}`. Absent on older servers. */
  now?: boolean
  /** The tool quotes `{{character}}`. Absent on older servers. */
  character?: boolean
  /** Item references this tool's wardrobe effects may put on, verbatim. Absent on older servers. */
  wears?: string[]
  /** Item references this tool's wardrobe effects may take off, verbatim. Absent on older servers. */
  takesOff?: string[]
  /** Slots this tool's wardrobe effects may clear. Absent on older servers. */
  clearsSlots?: string[]
  /** Inventory object references this tool reads (tests, quotes, draws from). Absent on older servers. */
  inventoryReads?: string[]
  /** `inventoryAggregate` keys this tool tests (`equipped.names`, …). Absent on older servers. */
  inventoryAggregates?: string[]
  /** References this tool's inventory effects may equip, verbatim. Absent on older servers. */
  equips?: string[]
  /** References this tool's inventory effects may unequip, verbatim. Absent on older servers. */
  unequips?: string[]
  /** Archetype references this tool's inventory effects may pick up, verbatim. Absent on older servers. */
  picksUp?: string[]
}

/** A runnable tool in the resolved roster. */
export interface CustomTool {
  /** Identity — what the run call names. Never displayed. */
  name: string
  /** What to display. Server-resolved, so `title` is always present. */
  title: string
  description: string
  parameters: Record<string, CustomToolParameter>
  /** Absent on a roster from an older server; treated as "quotes nothing". */
  references?: CustomToolReferences
  defaultVisibility: 'public' | 'whisper'
  sourceTier: string
  /** Present on per-character variants that shadow a broader definition. */
  characterLabel?: string
  /** Disambiguates a character-labeled variant on the run call. */
  asCharacterId?: string
  /**
   * The running character's vault mount — the presets section's default save
   * destination. Null when the vault could not be resolved, in which case the
   * nearest shared store is offered first instead.
   */
  vaultMountPointId?: string | null
  definitionPath: string
  /** Which store holds the file — the Workbench edits it by this pair. */
  mountPointId?: string
  mountName: string
}

/** A definition file that failed load-time validation and stayed out of the roster. */
export interface CustomToolError {
  definitionPath: string
  mountPointId?: string
  mountName: string
  tier: string
  reason: string
}

export interface CustomToolsRosterResponse {
  tools: CustomTool[]
  errors: CustomToolError[]
  /** Tools dropped because the roster hit its cap — surfaced, never silent. */
  droppedForCap?: string[]
}

/** Above this many tools, the picker earns a search box. */
export const SEARCH_THRESHOLD = 6

/**
 * Identity of a roster entry. `name` alone isn't unique — a per-character
 * variant shadows a broader definition under the same name.
 */
export function toolKey(tool: CustomTool): string {
  return `${tool.name}::${tool.asCharacterId ?? ''}`
}

/** What the picker matches a search against. */
export function searchHaystack(tool: CustomTool): string {
  return `${tool.title} ${tool.name} ${tool.description} ${tool.characterLabel ?? ''}`.toLowerCase()
}

/** A store on the preset walk. Mirrors `ToolPresetStore` (`lib/pascal/tool-preset-pool.ts`). */
export interface PresetStore {
  tier: string
  mountPointId: string
  mountName: string
}

/** What `GET …/custom-tools?action=presets` answers with. */
export interface ToolPresetPoolResponse {
  /** The nearest preset of each name, sorted by name. */
  presets: Array<PresetStore & { name: string; path: string; shadows: PresetStore[] }>
  /** Every store on the walk, nearest first — where a preset may be filed. */
  stores: PresetStore[]
  unread: Array<Omit<PresetStore, 'mountPointId'> & { mountPointId: string | null; reason: string }>
}

/** One row of the reference panel: a placeholder and what it stands for. */
export interface ReferenceRow {
  placeholder: string
  meaning: string
}

/**
 * What the chosen tool actually quotes, in the order a reader wants it.
 *
 * Every row is an occurrence the server found in the definition's own strings.
 * Nothing is listed because the format merely permits it: a tool that never
 * writes `{{value}}` does not get a `{{value}}` row, and a parameter you are
 * filling in above appears here only if some message or prompt quotes it back.
 */
export function referenceRows(tool: CustomTool): ReferenceRow[] {
  const refs = tool.references
  if (!refs) return []

  const rows: ReferenceRow[] = []

  if (refs.value) {
    rows.push({ placeholder: '{{value}}', meaning: 'the value the roll finally settles on' })
  }
  if (refs.roll) {
    rows.push({ placeholder: '{{roll}}', meaning: 'the raw draw, before the tool does its arithmetic' })
  }
  if (refs.dice) {
    rows.push({ placeholder: '{{dice}}', meaning: 'the dice, die by die, with the modifier' })
  }
  if (refs.llm) {
    rows.push({ placeholder: '{{llm}}', meaning: "the oracle's answer to the question this tool poses" })
  }
  if (refs.now) {
    rows.push({ placeholder: '{{now}}', meaning: 'the moment the run began, to the millisecond' })
  }
  if (refs.character) {
    rows.push({ placeholder: '{{character}}', meaning: 'the name of the character the run is made for' })
  }

  for (const name of refs.params) {
    rows.push({
      placeholder: `{{params.${name}}}`,
      meaning: tool.parameters[name]?.description ?? `whatever you set “${name}” to above`,
    })
  }

  for (const key of refs.metadata) {
    rows.push({
      placeholder: `{{metadata.${key}}}`,
      meaning: `“${key}” from the invoking character's own fact sheet (metadata.json)`,
    })
  }

  for (const path of refs.state) {
    rows.push({
      placeholder: `{{state.${path}}}`,
      meaning: `“${path}” from the story's persistent state`,
    })
  }

  return rows
}
