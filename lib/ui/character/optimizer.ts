/**
 * The character optimizer ("Refine from Memories & Instructions"): what a run
 * is asked for, what it proposes, and the label and badge of each field a
 * suggestion may touch. Moved from `components/characters/optimizer/types.ts`
 * and `field-meta.ts` (5.0 port, L12); shared by both UIs.
 */

export interface OptimizerConnectionProfile {
  id: string;
  name: string;
}

export interface BehavioralPattern {
  pattern: string;
  evidence: string;
  frequency: string;
}

export interface OptimizerAnalysis {
  behavioralPatterns: BehavioralPattern[];
  summary: string;
}

export interface OptimizerGeneratedWardrobeItem {
  title: string;
  description: string;
  imagePrompt?: string;
  types: string[];
  appropriateness?: string;
  isDefault?: boolean;
}

export interface OptimizerSuggestion {
  id: string;
  field: string;
  /**
   * For an existing scenario/system prompt/wardrobe item, the item's id. For a
   * `physicalDescription` suggestion, the sub-field key being refined
   * (`fullDescription` | `shortPrompt` | `mediumPrompt` | `longPrompt` | `completePrompt`).
   */
  subId?: string;
  subName?: string;
  title?: string;
  /** Suggested name for a brand-new system prompt or wardrobe item (only when no `subId`). */
  name?: string;
  currentValue: string;
  proposedValue: string;
  rationale: string;
  significance: number;
  memoryExcerpts: string[];
  /** Structured payload for a brand-new wardrobe item (field='wardrobeItems', no subId). */
  wardrobeItem?: OptimizerGeneratedWardrobeItem;
}

export type OptimizerPhase = 'preflight' | 'progress' | 'review' | 'apply' | 'suggestions-file-written';

export type OptimizerOutputMode = 'apply' | 'suggestions-file';

export type OptimizerSubStepKind = 'general' | 'scenario' | 'systemPrompt' | 'physicalDescription' | 'wardrobe' | 'properties' | 'newSystemPrompts';

export interface OptimizerSubStep {
  kind: OptimizerSubStepKind;
  label: string;
  index: number;
  total: number;
}

export type SuggestionDecision = 'accepted' | 'rejected' | 'edited';

export interface OptimizerFilterOptions {
  maxMemories: number;
  searchQuery: string;
  useSemanticSearch: boolean;
  sinceDate: string | null;
  beforeDate: string | null;
}

/** What a refinement run works from: memories, the author's instructions, or both. */
export interface OptimizerSourceOptions {
  useMemories: boolean;
  instructions: string;
}

export const OPTIMIZER_FIELD_LABELS: Record<string, string> = {
  identity: 'Identity',
  description: 'Description',
  manifesto: 'Manifesto',
  personality: 'Personality',
  scenarios: 'Scenario',
  exampleDialogues: 'Example Dialogues',
  firstMessage: 'First Message',
  systemPrompt: 'System Prompt',
  systemPrompts: 'System Prompt',
  physicalDescription: 'Physical Description',
  talkativeness: 'Talkativeness',
  wardrobeItems: 'Wardrobe',
  aliases: 'Alias',
  title: 'Title',
};

export const OPTIMIZER_FIELD_BADGE_CLASS: Record<string, string> = {
  identity: 'qt-badge-primary',
  description: 'qt-badge-secondary',
  manifesto: 'qt-badge-primary',
  personality: 'qt-badge-character',
  scenarios: 'qt-badge-project',
  exampleDialogues: 'qt-badge-chat',
  firstMessage: 'qt-badge-message',
  systemPrompt: 'qt-badge-memory',
  systemPrompts: 'qt-badge-memory',
  physicalDescription: 'qt-badge-user-character',
  talkativeness: 'qt-badge-chat',
  wardrobeItems: 'qt-badge-user-character',
  aliases: 'qt-badge-primary',
  title: 'qt-badge-primary',
};
