/**
 * Summon From Lore (the AI character import): its steps, their names, a run's
 * state and the small sums over its answers.
 */

import type { QuilltapExport } from '@/lib/export/types';
import type { SourceNote } from '@/lib/files/source-note';

// ============================================================================
// Wizard Steps
// ============================================================================

/** UI wizard steps (1-indexed) */
export type WizardUIStep = 1 | 2 | 3 | 4;

// ============================================================================
// Step Progress
// ============================================================================

export type AIImportStepName =
  | 'analyzing'
  | 'character_basics'
  | 'first_message'
  | 'system_prompts'
  | 'physical_descriptions'
  | 'wardrobe_items'
  | 'pronouns'
  | 'memories'
  | 'chats'
  | 'assembly'
  | 'validation'
  | 'repair';

export type StepStatus = 'pending' | 'in_progress' | 'complete' | 'error' | 'skipped';

export interface StepProgress {
  status: StepStatus;
  snippet?: string;
  error?: string;
}

// ============================================================================
// Uploaded File
// ============================================================================

export interface UploadedSourceFile {
  id: string;
  name: string;
  size: number;
}

// ============================================================================
// Generation State
// ============================================================================

export interface AIImportGenerationState {
  generating: boolean;
  steps: Record<AIImportStepName, StepProgress>;
  result: QuilltapExport | null;
  stepResults: Record<string, unknown> | null;
  errors: Record<string, string>;
  /** What the run under way, or last ended, cut or left out. */
  sourceNotes: SourceNote[];
  /** The same of the run that made `result`, which a later failed run leaves standing. */
  resultNotes: SourceNote[];
}

// ============================================================================
// Step Display Info
// ============================================================================

export const STEP_DISPLAY_NAMES: Record<AIImportStepName, string> = {
  analyzing: 'Analyzing Source Material',
  character_basics: 'Extracting Character Basics',
  first_message: 'Generating Dialogue',
  system_prompts: 'Creating System Prompts',
  physical_descriptions: 'Describing Appearance',
  wardrobe_items: 'Generating Wardrobe',
  pronouns: 'Determining Pronouns & Aliases',
  memories: 'Generating Memories',
  chats: 'Creating Example Chat',
  assembly: 'Assembling Export',
  validation: 'Validating Data',
  repair: 'Repairing Issues',
};

/** Steps that are always shown in progress */
export const CORE_STEPS: AIImportStepName[] = [
  'character_basics',
  'first_message',
  'system_prompts',
  'physical_descriptions',
  'wardrobe_items',
  'pronouns',
  'assembly',
  'validation',
];

/** Every step, before a run begins. */
export const INITIAL_STEPS: Record<AIImportStepName, StepProgress> = {
  analyzing: { status: 'pending' },
  character_basics: { status: 'pending' },
  first_message: { status: 'pending' },
  system_prompts: { status: 'pending' },
  physical_descriptions: { status: 'pending' },
  wardrobe_items: { status: 'pending' },
  pronouns: { status: 'pending' },
  memories: { status: 'pending' },
  chats: { status: 'pending' },
  assembly: { status: 'pending' },
  validation: { status: 'pending' },
  repair: { status: 'pending' },
};

/**
 * How many rows an import brought in. The server sends `imported` as a counts
 * object (`QuilltapExportCounts`), never a number (#284).
 */
export function totalImportedCount(imported: unknown): number {
  if (typeof imported === 'number') return imported;
  if (!imported || typeof imported !== 'object') return 0;
  return Object.values(imported as Record<string, unknown>).reduce<number>(
    (n, v) => n + (typeof v === 'number' && Number.isFinite(v) ? v : 0),
    0,
  );
}

/**
 * A filename stem from the summoned character's name: path separators and
 * characters Windows or macOS refuse are dropped, runs of whitespace collapse,
 * and an empty result falls back to `character`.
 */
export function qtapFilenameStem(name: string | null | undefined): string {
  const stem = (name ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '')
    .trim()
    .replace(/^\.+/, '');
  return stem || 'character';
}
