/**
 * The Search & Replace wizard for one chat or one character: its steps, its
 * state, and when it may go on or back. Shared by React's `useSearchReplace`
 * and the Angular app's. The Library-wide page is `global-replace.ts`.
 *
 * Client-safe.
 *
 * @module lib/ui/search-replace/scoped-replace
 */

import type { SearchReplacePreview, SearchReplaceResult, SearchReplaceScope } from '@/lib/search-replace/types'

/**
 * Wizard step definition
 */
export interface WizardStep {
  id: 'scope' | 'search' | 'confirm' | 'processing' | 'results';
  title: string;
}

/**
 * Wizard steps configuration
 */
export const WIZARD_STEPS: WizardStep[] = [
  { id: 'scope', title: 'Select Scope' },
  { id: 'search', title: 'Search & Replace' },
  { id: 'confirm', title: 'Confirm Changes' },
  { id: 'processing', title: 'Processing' },
  { id: 'results', title: 'Results' },
];

/**
 * State for the useSearchReplace hook
 */
export interface SearchReplaceState {
  // Wizard state
  currentStep: WizardStep['id'];

  // Form state
  scope: SearchReplaceScope | null;
  searchText: string;
  replaceText: string;
  includeMessages: boolean;
  includeMemories: boolean;
  confirmed: boolean;

  // Preview
  preview: SearchReplacePreview | null;
  loadingPreview: boolean;
  previewError: string | null;

  // Execution
  executing: boolean;
  executionPhase: string;
  result: SearchReplaceResult | null;
  error: string | null;
}

/** The wizard's state on opening: a pre-selected scope skips the scope step. */
export function initialStateFor(initialScope: SearchReplaceScope | undefined): SearchReplaceState {
  return {
    currentStep: initialScope ? 'search' : 'scope',
    scope: initialScope || null,
    searchText: '',
    replaceText: '',
    includeMessages: true,
    includeMemories: true,
    confirmed: false,
    preview: null,
    loadingPreview: false,
    previewError: null,
    executing: false,
    executionPhase: '',
    result: null,
    error: null,
  };
}

/** Whether the forward button of the step shown may be pressed. */
export function canProceedFrom(state: SearchReplaceState): boolean {
  switch (state.currentStep) {
    case 'scope':
      return state.scope !== null;
    case 'search':
      return state.searchText.trim().length > 0 && state.preview !== null &&
             (state.preview.messageMatches > 0 || state.preview.memoryMatches > 0);
    case 'confirm':
      return state.confirmed;
    case 'processing':
      return false;
    case 'results':
      return true;
    default:
      return false;
  }
}

/** Never from the first step, while it runs, or from the results. */
export function canGoBackFrom(step: WizardStep['id']): boolean {
  return WIZARD_STEPS.findIndex(s => s.id === step) > 0 && step !== 'processing' && step !== 'results';
}
