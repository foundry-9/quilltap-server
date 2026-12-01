/**
 * Which parameters of which built-in tools Run Tool offers a list for, and
 * what the list is made of. One table; `resolve.ts` turns each entry into the
 * choices for one character in one chat, and a test holds every path here to
 * the tool's own input schema, so a renamed parameter cannot leave a dead
 * entry behind.
 *
 * A field path is a top-level parameter name, or `name[].field` for a field
 * of each row of an array-of-objects parameter.
 *
 * Tools with a better surface of their own elsewhere (the dice button, the
 * image dialog, the whisper and mail dialogs, the outfit and inventory
 * dialogs, Pascal's table) are listed here all the same: a `/tool_name`
 * command lands on this form, and a blank box is no better there.
 *
 * Client-safe: data only.
 *
 * @module tools/operator-form/fields
 */

/** A listed field: what its list is made of, and a plainer name for it where the parameter's own is terse. */
export type ToolField = ToolFieldSource & {
  /** Shown as the field's label in place of the parameter name (`ref` → "Object"). */
  label?: string
}

/** What a field's list is made of. */
export type ToolFieldSource =
  /** Characters seated in this chat, the one running the tool left out. `present` keeps to those active or silent. */
  | { source: 'cast'; present?: boolean; acceptsId?: boolean }
  /** Every character on the instance, this chat's cast first. `as: 'id'` sends the id rather than the name. */
  | { source: 'characters'; includeSelf?: boolean; acceptsId?: boolean; as?: 'name' | 'id' }
  /** The characters `ask_carina` can reach from the one running the tool. */
  | { source: 'carina' }
  /** The letters in the running character's postbox. */
  | { source: 'mail' }
  /** Objects from the running character's inventory. */
  | { source: 'inventory'; which: InventoryChoiceSet }
  /** The folders the running character's objects are filed in. */
  | { source: 'inventoryFolders' }
  /** Wardrobe items the running character can reach. */
  | { source: 'wardrobe'; which: 'reachable' | 'own' | 'worn' }
  /** The numbered outfits the running character has worn in this chat. */
  | { source: 'outfitHistory' }
  /** The running character's most recent memories. `fill` loads the chosen memory into the rest of the form. */
  | { source: 'memories'; fill?: boolean }
  /** The document stores the running character can reach. */
  | { source: 'stores' }
  /**
   * Files (and folders) in the stores the running character can reach. As a
   * `uri` every store is listed; as a `path` only the store chosen in
   * `storeField` (and the scope in `scopeField`).
   */
  | { source: 'files'; as: 'uri' | 'path'; kinds: 'file' | 'folder' | 'any'; storeField?: string; scopeField?: string }
  /** The documents open beside this chat. */
  | { source: 'openDocuments' }
  /** This chat's terminal sessions. */
  | { source: 'terminals' }
  /** Pictures: this chat's gallery, the running character's album, or both. */
  | { source: 'images'; from: 'chat' | 'album' | 'both' }
  /** The groups the running character belongs to. */
  | { source: 'groups' }
  /** The key paths present in the state tier named by `contextField` (and `groupField`). */
  | { source: 'statePaths'; contextField: string; groupField: string }
  /** The custom tools this chat can see. */
  | { source: 'customTools' }
  /** The running character's conversations, newest first. `current` adds the literal "current". */
  | { source: 'conversations'; current?: boolean }
  /** The running character's own annotations in this chat, by message number. */
  | { source: 'annotations' }
  /** Pages `help_navigate` may open. */
  | { source: 'helpUrls' }
  /** A fixed list of suggestions. */
  | { source: 'static'; options: readonly string[] }

/** Which of a character's objects a field takes — the rule the tool itself applies to its `ref`. */
export type InventoryChoiceSet =
  /** Anything within reach: archetypes and the character's own archived objects included. */
  | 'any'
  /** Own objects, archived included (update, archive / restore). */
  | 'own'
  /** Own single objects that may change hands: no kits, nothing archived. */
  | 'givable'
  /** What may be taken up: objects not yet carried, and kits. */
  | 'equippable'
  /** What is carried now, and the kits with a member carried. */
  | 'carried'
  /** Archetypes an instance may be made of. */
  | 'archetypes'

const WARDROBE_SLOTS = ['top', 'bottom', 'footwear', 'accessories', 'hair'] as const

/** A document addressed by `uri`, or by `mount_point` + `path`. */
function docTarget(
  kinds: 'file' | 'folder' | 'any',
  opts: { pathField?: string; scoped?: boolean } = {},
): Record<string, ToolField> {
  return {
    uri: { source: 'files', as: 'uri', kinds, label: kinds === 'folder' ? 'Folder address' : 'Document address' },
    mount_point: { source: 'stores', label: 'Store' },
    [opts.pathField ?? 'path']: {
      source: 'files',
      as: 'path',
      kinds,
      storeField: 'mount_point',
      // `doc_grep` has no `scope` parameter; every other document tool does.
      ...(opts.scoped === false ? {} : { scopeField: 'scope' }),
    },
  }
}

export const TOOL_FORM_FIELDS: Readonly<Record<string, Readonly<Record<string, ToolField>>>> = {
  // --- people -------------------------------------------------------------
  ask_carina: { character: { source: 'carina', label: 'Ask' } },
  whisper: { target: { source: 'cast', present: true, label: 'Whisper to' } },
  send_mail: {
    character: { source: 'characters', acceptsId: true, label: 'Write to' },
    in_reply_to: { source: 'mail' },
  },
  read_mail: { letter: { source: 'mail' } },
  discard_mail: { letter: { source: 'mail' } },

  // --- the Inventory ------------------------------------------------------
  inventory_list: { folder: { source: 'inventoryFolders' } },
  inventory_read: { ref: { source: 'inventory', which: 'any', label: 'Object' } },
  inventory_equip: { refs: { source: 'inventory', which: 'equippable', label: 'Objects to take up' } },
  inventory_unequip: { refs: { source: 'inventory', which: 'carried', label: 'Objects to set down' } },
  inventory_pick_up: { ref: { source: 'inventory', which: 'archetypes', label: 'Archetype' } },
  inventory_update: { ref: { source: 'inventory', which: 'own', label: 'Object' } },
  inventory_archive: { ref: { source: 'inventory', which: 'own', label: 'Object' } },
  inventory_give: {
    ref: { source: 'inventory', which: 'givable', label: 'Object' },
    to: { source: 'cast', acceptsId: true, label: 'Give to' },
  },

  // --- the wardrobe -------------------------------------------------------
  wardrobe_list: { type_filter: { source: 'static', options: WARDROBE_SLOTS } },
  wardrobe_read: { item_id: { source: 'wardrobe', which: 'reachable', label: 'Wardrobe item' } },
  wardrobe_create: {
    recipient: { source: 'cast' },
    component_item_ids: { source: 'wardrobe', which: 'reachable' },
  },
  wardrobe_update: {
    item_id: { source: 'wardrobe', which: 'own', label: 'Wardrobe item' },
    component_item_ids: { source: 'wardrobe', which: 'reachable' },
  },
  wardrobe_archive: { item_id: { source: 'wardrobe', which: 'own', label: 'Wardrobe item' } },
  wardrobe_wear: { 'operations[].item_id': { source: 'wardrobe', which: 'reachable', label: 'Wardrobe item' } },
  wardrobe_take_off: { 'operations[].item_id': { source: 'wardrobe', which: 'worn', label: 'Wardrobe item' } },
  wardrobe_rollback: { index: { source: 'outfitHistory', label: 'Outfit' } },

  // --- memory -------------------------------------------------------------
  read_memory: { id: { source: 'memories', label: 'Memory' } },
  edit_memory: {
    id: { source: 'memories', fill: true, label: 'Memory' },
    about_character_id: { source: 'characters', includeSelf: true, as: 'id', label: 'About' },
    related_memory_ids: { source: 'memories', label: 'Related memories' },
  },
  search: { aboutCharacter: { source: 'characters', label: 'About' } },

  // --- documents ----------------------------------------------------------
  doc_read_file: docTarget('file'),
  doc_write_file: docTarget('file'),
  doc_str_replace: docTarget('file'),
  doc_insert_text: docTarget('file'),
  doc_read_frontmatter: docTarget('file'),
  doc_update_frontmatter: docTarget('file'),
  doc_read_heading: docTarget('file'),
  doc_update_heading: docTarget('file'),
  doc_move_file: docTarget('file'),
  doc_delete_file: docTarget('file'),
  doc_open_document: docTarget('file'),
  doc_grep: docTarget('any', { scoped: false }),
  doc_list_files: docTarget('folder', { pathField: 'folder' }),
  doc_create_folder: docTarget('folder'),
  doc_delete_folder: docTarget('folder'),
  doc_copy_file: {
    source_uri: { source: 'files', as: 'uri', kinds: 'file', label: 'Source address' },
    dest_uri: { source: 'files', as: 'uri', kinds: 'any', label: 'Destination address' },
    source_mount_point: { source: 'stores', label: 'Source store' },
    source_path: { source: 'files', as: 'path', kinds: 'file', storeField: 'source_mount_point' },
    dest_mount_point: { source: 'stores', label: 'Destination store' },
    dest_path: { source: 'files', as: 'path', kinds: 'folder', storeField: 'dest_mount_point' },
  },
  doc_close_document: { path: { source: 'openDocuments', label: 'Open document' }, mount_point: { source: 'stores', label: 'Store' } },
  doc_focus: { path: { source: 'openDocuments', label: 'Open document' }, mount_point: { source: 'stores', label: 'Store' } },
  edit_custom_tool: { mount_point: { source: 'stores', label: 'Store' } },

  // --- pictures -----------------------------------------------------------
  keep_image: { uuid: { source: 'images', from: 'chat', label: 'Image' } },
  attach_image: { uuid: { source: 'images', from: 'album', label: 'Image' } },
  describe_image: { uuid: { source: 'images', from: 'both', label: 'Image' } },
  list_images: { saved_by: { source: 'characters', includeSelf: true, acceptsId: true } },

  // --- the rest -----------------------------------------------------------
  state: {
    group: { source: 'groups' },
    path: { source: 'statePaths', contextField: 'context', groupField: 'group' },
  },
  run_custom: { tool: { source: 'customTools', label: 'Custom tool' } },
  log_read: {
    conversationId: { source: 'conversations', current: true, label: 'Conversation' },
    character: { source: 'characters', includeSelf: true, acceptsId: true },
  },
  read_conversation: { conversationId: { source: 'conversations', label: 'Conversation' } },
  delete_annotation: { message_index: { source: 'annotations', label: 'Annotated message' } },
  terminal_read: { sessionId: { source: 'terminals', label: 'Terminal' } },
  help_navigate: { url: { source: 'helpUrls', label: 'Page' } },
}

/** The fields of one tool that take choices; empty for a tool with none (plugin tools, too). */
export function toolFormFields(toolName: string): Readonly<Record<string, ToolField>> {
  return Object.prototype.hasOwnProperty.call(TOOL_FORM_FIELDS, toolName) ? TOOL_FORM_FIELDS[toolName] : {}
}

/** The plainer names a tool's listed fields go by, keyed by field path. */
export function toolFormLabels(toolName: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [path, field] of Object.entries(toolFormFields(toolName))) {
    if (field.label) out[path] = field.label
  }
  return out
}
