/**
 * What the Workbench's routes answer with, in a module with no server import,
 * so the browser apps can read the types (`workbench.ts`, which re-exports
 * them, is server code).
 *
 * @module lib/pascal/workbench.types
 */

import type { WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import type { WardrobeOrigin } from '@/lib/wardrobe/wardrobe-container';
import type { Visibility } from './custom-tool.types';

/** What a store is attached to. One store can carry several of these. */
export interface MountAttachment {
  kind: 'general' | 'project' | 'group' | 'character' | 'unattached';
  /** The attached entity's id — absent for `general` and `unattached`. */
  id?: string;
  /** Human-readable badge text: the project/group/character name, etc. */
  label: string;
}

/** A valid definition, as the library lists it. */
export interface CustomToolLibraryEntry {
  valid: true;
  name: string;
  title: string;
  description: string;
  disabled: boolean;
  /** Which availability clause this tool declares, if any. */
  gate: 'available' | 'withheld' | null;
  defaultVisibility: Visibility;
  rollForm: 'range' | 'dice' | 'inventory';
  /** Whether the tool consults an LLM mid-run. */
  llm: boolean;
  /** How many trigger phrases the tool listens for (0 = none). */
  triggerCount: number;
  /** Whether the tool holds its runs for the operator (operator intervention). */
  intervention: boolean;
  /**
   * What the tool does to the world (`customToolEffect`): `read` unless it
   * carries effects, then `write`. A storyteller bid ranks it by this.
   */
  effect: 'read' | 'write';
  parameterCount: number;
  outcomeCount: number;
  mountPointId: string;
  mountName: string;
  definitionPath: string;
  attachments: MountAttachment[];
}

/** A broken definition file, listed rather than hidden. */
export interface CustomToolLibraryError {
  valid: false;
  definitionPath: string;
  mountPointId: string;
  mountName: string;
  reason: string;
  attachments: MountAttachment[];
}

export interface CustomToolLibraryResponse {
  tools: CustomToolLibraryEntry[];
  errors: CustomToolLibraryError[];
}

/** A save target, with the names already on that store's table. */
export interface DestinationStore {
  mountPointId: string;
  mountName: string;
  /** Names already defined in this store — a duplicate would be a load-time rejection. */
  existingToolNames: string[];
}

export interface CustomToolDestinations {
  /** The General store, or null when unprovisioned. */
  general: DestinationStore | null;
  projects: Array<{ projectId: string; projectName: string; stores: DestinationStore[] }>;
  groups: Array<{ groupId: string; groupName: string; stores: Array<DestinationStore & { official: boolean }> }>;
  characters: Array<{ characterId: string; characterName: string } & DestinationStore>;
  /** Enabled stores attached to nothing — inert until linked. */
  other: DestinationStore[];
}

/** One item reference of a dry-run wardrobe gesture, as the bench's chair would find it. */
export type PreviewWardrobeItemResolution =
  | {
      ref: string;
      found: {
        id: string;
        title: string;
        types: WardrobeItemType[];
        origin: WardrobeOrigin;
        imageFileId: string | null;
      };
    }
  | {
      ref: string;
      found: null;
      /** Why the applier would skip it — `resolveWearable`'s reason code. */
      reason: 'not_found' | 'archived' | 'slot';
      /** The same reason in `resolveWearable`'s own words. */
      message: string;
    };

/**
 * What a bench roll's wardrobe gestures would have found, had the character in
 * the chair rolled for real — returned beside a `?action=preview` result when
 * the fact sheet names a character. A read; the bench never applies anything.
 */
export interface PreviewWardrobeResolution {
  /** The definition effect's index (matches `ResolvedEffect.index`). */
  index: number;
  items: PreviewWardrobeItemResolution[];
}
