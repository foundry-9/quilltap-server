/**
 * Reserved tool names — the one list.
 *
 * A plugin tool may not take the name of one of Quilltap's own tools: every
 * built-in tool (the keys of `BUILT_IN_TOOL_EFFECTS`, `lib/tools/effects.ts`)
 * and every former name of a renamed one (the keys of `FORMER_TOOL_NAMES`,
 * `lib/tools/former-names.ts`), since a former name still reaches the tool it
 * became. The tool registry drops a plugin tool whose name is reserved when it
 * gathers definitions, and records it as that plugin's error. The host also
 * lends {@link isReservedToolName} to plugins as a host service, so a plugin
 * with dynamic tools (MCP) can rename one before it collides.
 *
 * The list is written out, not derived, so this module imports nothing, sits
 * in the core layer (the plugin registry and the CLI's plugin kit both read
 * it, and neither may import `lib/tools/`), and stays small wherever it is
 * bundled. A unit test (`__tests__/unit/lib/constants/reserved-tool-names.test.ts`)
 * holds it equal to the two tables: adding or renaming a built-in tool means
 * adding its name here.
 *
 * @module constants/reserved-tool-names
 */

/** Every tool name a plugin may not use, sorted. */
export const RESERVED_TOOL_NAMES: readonly string[] = [
  'ask_carina',
  'attach_image',
  'describe_image',
  'doc_copy_file',
  'doc_create_folder',
  'doc_delete_blob',
  'doc_delete_file',
  'doc_delete_folder',
  'doc_focus',
  'doc_grep',
  'doc_insert_text',
  'doc_list_blobs',
  'doc_list_files',
  'doc_move_file',
  'doc_move_folder',
  'doc_open_document',
  'doc_read_blob',
  'doc_read_file',
  'doc_read_frontmatter',
  'doc_read_heading',
  'doc_str_replace',
  'doc_update_frontmatter',
  'doc_update_heading',
  'doc_write_blob',
  'doc_write_file',
  'edit_custom_tool',
  'edit_memory',
  'find_documents',
  'generate_image',
  'help_navigate',
  'help_search',
  'help_settings',
  'inventory_archive',
  'inventory_create',
  'inventory_equip',
  'inventory_give',
  'inventory_list',
  'inventory_read',
  'inventory_unequip',
  'inventory_update',
  'keep_image',
  'list_documents',
  'list_images',
  'list_mail',
  'log_create_entry',
  'log_grep',
  'log_read',
  'lookup_atlas',
  'lookup_character',
  'lookup_chat_state',
  'lookup_conversations',
  'lookup_group',
  'lookup_memories',
  'lookup_messages',
  'lookup_pictures',
  'lookup_project',
  'lookup_wardrobe',
  'project_info',
  'read_conversation',
  'read_mail',
  'read_memory',
  'read_messages',
  'request_full_context',
  'rng',
  'run_custom',
  'run_sql',
  'search',
  'search_web',
  'self_inventory',
  'send_mail',
  'show_image',
  'state',
  'submit_final_response',
  'terminal_list',
  'terminal_read',
  'theme_check_contrast',
  'theme_lookup_hooks',
  'theme_lookup_tokens',
  'theme_propose',
  'theme_read_draft',
  'upsert_annotation',
  'wardrobe_archive',
  'wardrobe_create',
  'wardrobe_history',
  'wardrobe_list',
  'wardrobe_read',
  'wardrobe_rollback',
  'wardrobe_take_off',
  'wardrobe_update',
  'wardrobe_wear',
  'whisper',
];

const RESERVED = new Set<string>(RESERVED_TOOL_NAMES);

/** Whether a plugin tool would take the name of one of Quilltap's own tools. */
export function isReservedToolName(name: string): boolean {
  return RESERVED.has(name);
}
