/**
 * The actions of `model-management.ts`, apart from the server code that runs
 * them, so the browser can name one.
 *
 * @module llm/model-management-actions
 */

/** The actions a caller may ask for on one model. */
export const MODEL_MANAGEMENT_ACTIONS = ['load', 'unload', 'download', 'remove'] as const
export type ModelManagementAction = (typeof MODEL_MANAGEMENT_ACTIONS)[number]
