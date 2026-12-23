/**
 * Search and Replace Feature Types
 *
 * Type definitions for the search and replace functionality
 * across chat messages and memories. The request and result shapes the
 * service reads are in lib/search-replace/types.ts.
 */

import type { SearchReplaceScope, SearchReplaceResult } from '@/lib/search-replace/types';
import type { SearchReplaceState } from '@/lib/ui/search-replace/scoped-replace';

export { WIZARD_STEPS, type SearchReplaceState, type WizardStep } from '@/lib/ui/search-replace/scoped-replace';

/**
 * Props for the SearchReplaceModal component
 */
export interface SearchReplaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Pre-selected scope from entry point */
  initialScope?: SearchReplaceScope;
  /** Entity names for display */
  chatTitle?: string;
  characterName?: string;
  /** Current chat ID if opened from chat context */
  currentChatId?: string;
  /** Callback when search/replace completes with results */
  onComplete?: (result: SearchReplaceResult) => void;
}

/**
 * Actions for the useSearchReplace hook
 */
export interface SearchReplaceActions {
  setScope: (scope: SearchReplaceScope) => void;
  setSearchText: (text: string) => void;
  setReplaceText: (text: string) => void;
  setIncludeMessages: (include: boolean) => void;
  setIncludeMemories: (include: boolean) => void;
  setConfirmed: (confirmed: boolean) => void;
  nextStep: () => void;
  prevStep: () => void;
  fetchPreview: () => Promise<void>;
  execute: () => Promise<void>;
  reset: () => void;
}

/**
 * Return type for the useSearchReplace hook
 */
export interface UseSearchReplaceReturn extends SearchReplaceState, SearchReplaceActions {
  canProceed: boolean;
  canGoBack: boolean;
}
