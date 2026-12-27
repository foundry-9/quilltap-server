/**
 * The name of the folder an owned store keeps its custom tools and presets in.
 *
 * Here, and not with the rest of Pascal's types, so that the list of an owned
 * store's fixed folders (`tier-item-folders.ts`) can name it: a domain may not
 * import `lib/pascal`. Pure and client-safe.
 *
 * @module lib/mount-index/tools-folder
 */

/** Well-known folder, at a store's root, holding custom-tool definitions and presets. */
export const TOOLS_FOLDER = 'Tools';
