/**
 * The own-vault core guard — which parts of a character's OWN vault the doc
 * tools keep from a character without `systemTransparency`.
 *
 * An opaque character may work in her own vault the way she works in any other
 * store she can reach, except for the files that make her who she is: every
 * root-level file (identity, description, manifesto, personality, physical
 * description, properties, metadata, …) and the managed folders below. She may
 * make, fill, rename and delete folders of her own at the root, and everything
 * else under a non-core folder — Scenarios, Knowledge, Tools, lore, files, and
 * whatever she makes — is hers to use.
 *
 * The same module answers which vault files are *managed* — read back as one of
 * the character's fields — for the guidance and the peer-vault gate
 * (`classifyVaultManagedFile`, `isPeerVaultClosedToWrites`).
 *
 * Pure and client-safe. The doc-tool gates (`lib/doc-edit/path-resolver.ts`,
 * `lib/tools/handlers/doc-edit/shared.ts`) are the callers; nothing else should
 * re-derive the rule.
 *
 * @module characters/vault/core-guard
 */

import { CHARACTER_PROMPTS_FOLDER, CHARACTER_SCENARIOS_FOLDER } from './paths';
import { DISGUISES_FOLDER } from '@/lib/disguises/folders';

/**
 * Root folders of a character vault that an opaque character may neither read
 * nor change through the doc tools. Matched case-insensitively against the
 * first path segment. The wardrobe, inventory and mail have their own tools
 * (`wardrobe_*`, `inventory_*`, the Post Office), which this guard does not
 * touch; `images/` holds the avatar and the photo gallery, reached through
 * `keep_image` / `list_images`. `Disguises/` is here so the peer-write and
 * folder-descendant guards see it, though it is closed to every character
 * whatever this guard says (the path resolver answers not-found); it is never
 * named in the refusal, which would confirm the folder exists.
 */
export const CHARACTER_VAULT_CORE_FOLDERS: readonly string[] = [
  CHARACTER_PROMPTS_FOLDER,
  'Wardrobe',
  'Outfits',
  'Inventory',
  'Atlas',
  'Mail',
  'images',
  DISGUISES_FOLDER,
];

/** The core folders the opaque character's refusal names: all but `Disguises`. */
const REFUSAL_NAMED_FOLDERS: readonly string[] = CHARACTER_VAULT_CORE_FOLDERS.filter((f) => f !== DISGUISES_FOLDER);

const CORE_FOLDER_KEYS = new Set(CHARACTER_VAULT_CORE_FOLDERS.map((f) => f.toLowerCase()));

/**
 * What the caller means to do at a path.
 * - `file`: read, write, create, delete or move a document or blob.
 * - `folder`: create, delete or move a folder.
 * - `list`: enumerate a folder's contents (the root may be listed; its core
 *   entries are filtered out with {@link isOwnVaultEntryHidden}).
 */
export type OwnVaultOperation = 'file' | 'folder' | 'list';

/** Split a store-relative path into its non-empty segments. */
export function ownVaultPathSegments(relativePath: string): string[] {
  return relativePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.');
}

/** True when the path is, or lies under, one of the core folders. */
export function isUnderCoreFolder(relativePath: string): boolean {
  const [first] = ownVaultPathSegments(relativePath);
  return first !== undefined && CORE_FOLDER_KEYS.has(first.toLowerCase());
}

/**
 * True when the operation at this path touches the vault's core and must be
 * refused for an opaque character in her own vault.
 */
export function isOwnVaultCorePath(relativePath: string, operation: OwnVaultOperation): boolean {
  const segments = ownVaultPathSegments(relativePath);
  if (isUnderCoreFolder(relativePath)) return true;
  switch (operation) {
    case 'file':
      // Root-level files are the character's own definition.
      return segments.length <= 1;
    case 'folder':
      // The root itself is not a folder she may create, delete or move.
      return segments.length === 0;
    case 'list':
      return false;
  }
}

/**
 * True when a listing or search entry in her own vault must be left out:
 * a root-level file, a core folder, or anything beneath one.
 */
export function isOwnVaultEntryHidden(relativePath: string, kind: 'file' | 'folder'): boolean {
  return isOwnVaultCorePath(relativePath, kind === 'folder' ? 'folder' : 'file');
}

/** The refusal an opaque character hears. Names the boundary so a model stops retrying. */
export function ownVaultCoreRefusal(relativePath: string): string {
  const shown = relativePath === '' ? '(the vault root)' : relativePath;
  return (
    `"${shown}" is part of the core of your own vault, which is closed to you: its root-level files ` +
    `and the ${REFUSAL_NAMED_FOLDERS.join(', ')} folders. ` +
    `Work in a folder of your own (Scenarios, Knowledge, Tools, or one you create) instead.`
  );
}

// ============================================================================
// Managed files — the files Quilltap reads back as one of the character's fields
// ============================================================================

/**
 * What a vault path is, when it is one Quilltap reads back as a field of the
 * character: a root-level file, a system prompt (`Prompts/*.md`) or a scenario
 * (`Scenarios/*.md`). `rootFile` is the lower-cased file name; the field text
 * for it is `managedFieldGuidance` (`lib/services/character-field-semantics.ts`).
 */
export type VaultManagedFile =
  | { kind: 'root-file'; rootFile: string }
  | { kind: 'prompt' }
  | { kind: 'scenario' };

const PROMPTS_FOLDER_KEY = CHARACTER_PROMPTS_FOLDER.toLowerCase();
const SCENARIOS_FOLDER_KEY = CHARACTER_SCENARIOS_FOLDER.toLowerCase();

/**
 * The one answer to "is this a character vault's managed file, and which one".
 * Null for anything else (a folder path, a file in an open folder, a
 * non-Markdown file in `Prompts/` or `Scenarios/`). Scenarios are open to the
 * owner under the core guard and still managed: they are read back as hers.
 */
export function classifyVaultManagedFile(relativePath: string): VaultManagedFile | null {
  const segments = ownVaultPathSegments(relativePath);
  if (segments.length === 0) return null;
  if (segments.length === 1) return { kind: 'root-file', rootFile: segments[0].toLowerCase() };
  const folder = segments[0].toLowerCase();
  const isMarkdown = segments[segments.length - 1].toLowerCase().endsWith('.md');
  if (folder === PROMPTS_FOLDER_KEY && isMarkdown) return { kind: 'prompt' };
  if (folder === SCENARIOS_FOLDER_KEY && isMarkdown) return { kind: 'scenario' };
  return null;
}

/**
 * True when the operation at this path would change what makes ANOTHER
 * character who she is: the core of her vault ({@link isOwnVaultCorePath}) or
 * anything in her `Scenarios/` folder. No character may write there, whatever
 * brought the vault into reach.
 */
export function isPeerVaultClosedToWrites(relativePath: string, operation: 'file' | 'folder'): boolean {
  if (isOwnVaultCorePath(relativePath, operation)) return true;
  const [first] = ownVaultPathSegments(relativePath);
  return first !== undefined && first.toLowerCase() === SCENARIOS_FOLDER_KEY;
}

/** The refusal a character hears on a write into another character's core. */
export function peerVaultCoreRefusal(ownerName: string, relativePath: string): string {
  const shown = relativePath === '' ? '(the vault root)' : relativePath;
  return (
    `"${shown}" is part of ${ownerName}'s own character, and only ${ownerName} or the operator may change it. ` +
    `You may read it; you may not write, move or delete it. Nothing was changed, and retrying will not help.`
  );
}
