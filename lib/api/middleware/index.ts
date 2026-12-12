/**
 * API Middleware Exports
 *
 * Central export point for all API middleware utilities.
 */

// Request context middleware
export {
  withContext,
  withContextParams,
  createContextHandler,
  createContextParamsHandler,
  createContextFreeHandler,
  checkServerReadiness,
  exists,
  type RequestContext,
  type ContextHandler,
  type ContextParamsHandler,
} from './context';

// Action parameter middleware, typed by the API contract (lib/api/contract/)
export {
  dispatchAction,
  withActionDispatch,
  withCollectionActionDispatch,
  getActionParam,
  isValidAction,
  getQueryParamsWithoutAction,
  refuseUndeclaredAction,
  type ActionHandler,
  type ActionTable,
} from './actions';

// File path utilities
export {
  getFilePath,
  getAvatarPath,
  buildFileReference,
} from './file-path';

// Data enrichment utilities
export {
  enrichWithApiKey,
  enrichWithTags,
  resolveEditorTags,
  enrichWithDefaultImage,
  enrichProfile,
  type EnrichedApiKey,
  type EnrichedTag,
  type EditorTag,
  type EnrichedDefaultImage,
} from './enrichment';
