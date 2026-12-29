/**
 * Characters, the groups and projects they belong to, and what is kept for each of them.
 *
 * @module lib/database/tables/characters
 */

import { CharacterPluginDataSchema } from '@/lib/schemas/character-plugin-data.types';
import { CharacterRowSchema } from '@/lib/schemas/character.types';
import { GroupRowSchema } from '@/lib/schemas/group.types';
import { HeldMailRowSchema } from '@/lib/schemas/held-mail.types';
import { ProjectRowSchema } from '@/lib/schemas/project.types';
import { WardrobeWearStatsRowSchema } from '@/lib/schemas/wardrobe-wear.types';
import { defineTable } from './define-table';

export const characters = defineTable({
  name: 'characters',
  database: 'main',
  schema: CharacterRowSchema,
  extraColumns: ['userId'],
});

/** `data` has no codec here: its repository has one (`character-plugin-data-codec.ts`). */
export const characterPluginData = defineTable({
  name: 'character_plugin_data',
  database: 'main',
  schema: CharacterPluginDataSchema,
});

export const groups = defineTable({
  name: 'groups',
  database: 'main',
  schema: GroupRowSchema,
});

export const projects = defineTable({
  name: 'projects',
  database: 'main',
  schema: ProjectRowSchema,
});

export const heldMail = defineTable({
  name: 'held_mail',
  database: 'main',
  schema: HeldMailRowSchema,
});

export const wardrobeWearStats = defineTable({
  name: 'wardrobe_wear_stats',
  database: 'main',
  schema: WardrobeWearStatsRowSchema,
});

export const CHARACTER_TABLES = [
  characters,
  characterPluginData,
  groups,
  projects,
  heldMail,
  wardrobeWearStats,
] as const;
