/**
 * State Tool Handler
 *
 * Executes state operations for fetching, setting, and deleting persistent
 * state across the four-tier cascade: chat → project → group → general.
 *
 * Supports path-based access with dot notation and array indexing. On a merged
 * fetch narrower tiers win (chat over project over group over general). The
 * merge and group resolution live in `@/lib/state/state-cascade`.
 */

import {
  StateToolInput,
  StateToolOutput,
  StateOperation,
  StateContext,
  validateStateInput,
} from '../state-tool';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import {
  parsePath,
  getAtPath,
  setAtPath as setAtPathPure,
  deleteAtPath,
} from '@/lib/state/state-paths';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { readGroupStoreUnreadableState } from '@/lib/groups/group-store/overlay';
import { readProjectStoreUnreadableState } from '@/lib/projects/project-store/overlay';
import {
  isStateUnreadable,
  loadGroupCandidates,
  resolveStateCascade,
  resolveGroupForContext,
  StateGroupResolutionError,
  type GroupScope,
  type StoredStateTier,
} from '@/lib/state/state-cascade';
import { readGeneralStateTier, readGeneralStateUnreadable, writeGeneralState } from '@/lib/mount-index/general-state';
import type { Group } from '@/lib/schemas/group.types';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { toolErrorMessage } from '@/lib/tool-failure';

// Re-export the pure path helpers so existing imports (lib/tools/index.ts,
// tests) keep resolving through the handler. New code should import them
// directly from '@/lib/state/state-paths'.
export { parsePath, getAtPath, deleteAtPath } from '@/lib/state/state-paths';

/**
 * Context required for state tool execution
 */
export interface StateToolContext {
  /** User ID for authentication and logging */
  userId: string;
  /** Chat ID for state operations */
  chatId: string;
  /** Project ID (optional, for project state access) */
  projectId?: string;
  /**
   * Responding character ID (optional). Scopes the group tier to this
   * character's own memberships (Knowledge's rule). Absent → no group tier.
   */
  characterId?: string;
}

/**
 * One tier of the cascade, resolved for a single operation: its current
 * state and the write that replaces it. `groupId` is set only for the group
 * tier, for logging. An `ok: false` result carries the typed tool error: the
 * tier does not apply here, or it could not be read. The write replaces the
 * whole tier, so a tier that only looks empty must never come back as `{}`.
 */
type TierResolution =
  | {
      ok: true;
      state: Record<string, unknown>;
      groupId?: string;
      /** Null when the record has gone; undefined for a write the job child buffers. */
      persist: (next: Record<string, unknown>) => Promise<unknown>;
    }
  | { ok: false; error: string };

/**
 * Error thrown during state execution
 */
export class StateError extends Error {
  constructor(
    message: string,
    public code: 'VALIDATION_ERROR' | 'EXECUTION_ERROR' | 'NOT_FOUND' | 'PERMISSION_DENIED'
  ) {
    super(message);
    this.name = 'StateError';
  }
}

/**
 * Set a value at a path, re-wrapping the pure helper's root-set error as a
 * typed `StateError` for callers in this handler. Otherwise identical to
 * {@link setAtPathPure}.
 */
export function setAtPath(
  obj: Record<string, unknown>,
  path: (string | number)[],
  value: unknown
): Record<string, unknown> {
  try {
    return setAtPathPure(obj, path, value);
  } catch (error) {
    throw new StateError(
      toolErrorMessage(error, 'Cannot set root state to non-object value'),
      'VALIDATION_ERROR'
    );
  }
}

/** What the model is told about a tier whose state could not be used. */
function unreadableTierError(tier: StoredStateTier, why: 'malformed' | 'read-failed'): string {
  return why === 'malformed'
    ? `The ${tier} state cannot be used: its state.json is not a valid JSON object. ` +
        `That file must be mended before ${tier} state can be read or changed.`
    : `The ${tier} state could not be read, so nothing in it was changed. Try again later.`;
}

/** What the model is told when a group is missing from the candidates because it could not be read. */
function groupsUnreadError(readable: Group[]): string {
  const named = readable.map((g) => `"${g.name}" (${g.id})`).join(', ');
  return 'The group state could not be read for every group this character belongs to, so nothing in it was changed. ' +
    (named ? `To use a group that could be read, name it: ${named}.` : 'Try again later.');
}

/**
 * Read `operation` off an input that may not have parsed, so an error
 * response can still echo the operation the caller asked for. Defaults to
 * `'fetch'` when the input is not an object or carries no operation.
 */
function operationOf(input: unknown): StateOperation {
  return typeof input === 'object' && input !== null && 'operation' in input
    ? (input as Record<string, unknown>).operation as StateOperation
    : 'fetch';
}

/**
 * Execute the state tool
 *
 * @param input - The tool input parameters
 * @param context - Execution context including user ID, chat ID, and optional project ID
 * @returns Tool output with operation result
 */
export async function executeStateTool(
  input: unknown,
  context: StateToolContext
): Promise<StateToolOutput> {
  const repos = getRepositories();

  try {
    // Validate input
    const parsed = validateStateInput(input);
    if (!parsed) {
      logger.warn('State tool validation failed', {
        context: 'state-handler',
        userId: context.userId,
        input,
      });
      return {
        success: false,
        operation: operationOf(input),
        error: 'Invalid input: operation is required and must be "fetch", "set", or "delete"',
      };
    }

    const { operation, context: stateContext, group: groupRef, path, value } = parsed;
    const parsedPath = parsePath(path);

    // Fetch chat
    const chat = await repos.chats.findById(context.chatId);
    if (!chat) {
      logger.warn('State tool: chat not found or permission denied', {
        context: 'state-handler',
        chatId: context.chatId,
        userId: context.userId,
      });
      return {
        success: false,
        operation,
        error: 'Chat not found or permission denied',
      };
    }

    const projectId = context.projectId || chat.projectId;
    const chatState = (chat.state || {}) as Record<string, unknown>;

    // The group tier follows the responding character's own memberships
    // (Knowledge's rule). Absent characterId → no group tier at all.
    const groupScope: GroupScope = context.characterId
      ? { kind: 'character', characterId: context.characterId }
      : { kind: 'none' };

    // Resolve one group for an explicit group-context op, returning a typed
    // tool error (never throwing) when it can't be pinned down. A group that
    // could not be read may be the one that is meant, so the one group left is
    // then not taken for the only one: it has to be named.
    const resolveGroupOrError = async (): Promise<
      { ok: true; group: Group } | { ok: false; error: string }
    > => {
      const { groups: candidates, incomplete } = await loadGroupCandidates(chat, groupScope);
      if (incomplete && (candidates.length === 0 || !groupRef?.trim())) {
        return { ok: false, error: groupsUnreadError(candidates) };
      }
      try {
        return { ok: true, group: resolveGroupForContext({ groupRef, candidates }) };
      } catch (error) {
        if (error instanceof StateGroupResolutionError) {
          return { ok: false, error: incomplete ? groupsUnreadError(candidates) : error.message };
        }
        throw error;
      }
    };

    const underscoreDenied = (verb: 'modified' | 'deleted'): StateToolOutput | null => {
      if (parsedPath.length > 0 && typeof parsedPath[0] === 'string' && parsedPath[0].startsWith('_')) {
        logger.warn(`State tool: attempted to ${verb === 'modified' ? 'modify' : 'delete'} user-only key`, {
          context: 'state-handler',
          userId: context.userId,
          chatId: context.chatId,
          characterId: context.characterId,
          path,
        });
        return {
          success: false,
          operation,
          context: stateContext,
          path,
          error: `Keys starting with underscore are user-only and cannot be ${verb} by AI`,
        };
      }
      return null;
    };

    const refuseGone = (targetContext: StateContext): StateToolOutput => {
      logger.warn('State tool: the record went before its state was written', {
        context: 'state-handler',
        chatId: context.chatId,
        characterId: context.characterId,
        operation,
        targetContext,
      });
      return {
        success: false,
        operation,
        context: targetContext,
        path,
        error: `The ${targetContext} this state belongs to is no longer there, so nothing was saved.`,
      };
    };

    const refuseUnreadable = (tier: StoredStateTier, why: 'malformed' | 'read-failed', error?: unknown): TierResolution => {
      logger.warn('State tool: tier could not be read; refused', {
        context: 'state-handler',
        userId: context.userId,
        chatId: context.chatId,
        characterId: context.characterId,
        operation,
        tier,
        why,
        ...(error ? { error: getErrorMessage(error) } : {}),
      });
      return { ok: false, error: unreadableTierError(tier, why) };
    };

    // Resolve one tier of the cascade to its current state and the write
    // that persists a replacement. The project/group/general/chat ladder
    // lives here once; fetch, set and delete all climb it.
    const resolveTier = async (tier: StateContext): Promise<TierResolution> => {
      if (tier === 'chat') {
        return {
          ok: true,
          state: chatState,
          persist: next => repos.chats.update(chat.id, { state: next }),
        };
      }
      try {
        return await withStrictRepositoryFailures(() => resolveStoredTier(tier));
      } catch (error) {
        return refuseUnreadable(tier, 'read-failed', error);
      }
    };

    // The tiers kept as a `state.json` in a store. Runs in the strict scope: a
    // read that fails throws, and does not answer "no project" or `{}`.
    const resolveStoredTier = async (tier: StoredStateTier): Promise<TierResolution> => {
      switch (tier) {
        case 'project': {
          // Projects are global to the instance now — no per-user ownership.
          const project = projectId ? await repos.projects.findById(projectId) : null;
          if (!project) {
            return { ok: false, error: 'Chat is not part of a project' };
          }
          if (await isStateUnreadable(project, readProjectStoreUnreadableState)) {
            return refuseUnreadable(tier, 'malformed');
          }
          return {
            ok: true,
            state: (project.state || {}) as Record<string, unknown>,
            persist: next => repos.projects.update(project.id, { state: next }),
          };
        }
        case 'group': {
          const resolved = await resolveGroupOrError();
          if (!resolved.ok) {
            return { ok: false, error: resolved.error };
          }
          if (await isStateUnreadable(resolved.group, readGroupStoreUnreadableState)) {
            return refuseUnreadable(tier, 'malformed');
          }
          const groupId = resolved.group.id;
          return {
            ok: true,
            state: (resolved.group.state || {}) as Record<string, unknown>,
            groupId,
            persist: next => repos.groups.update(groupId, { state: next }),
          };
        }
        case 'general': {
          const general = await readGeneralStateTier();
          if (!general.readable) {
            // The tier does not say which it was; the file itself does.
            return refuseUnreadable(tier, (await readGeneralStateUnreadable()) ? 'malformed' : 'read-failed');
          }
          return {
            ok: true,
            state: general.state,
            persist: next => writeGeneralState(next),
          };
        }
      }
    };

    // Handle operations
    switch (operation) {
      case 'fetch': {
        let resultValue: unknown;
        let groupIdForLog: string | undefined;

        if (stateContext === undefined) {
          // Merged cascade (chat over project over group over general).
          const cascade = await resolveStateCascade({ chat, groupScope });
          groupIdForLog = cascade.groupTier.appliedGroupId;
          resultValue = getAtPath(cascade.merged, parsedPath);
        } else {
          const tier = await resolveTier(stateContext);
          if (!tier.ok) {
            return { success: false, operation, context: stateContext, path, error: tier.error };
          }
          groupIdForLog = tier.groupId;
          resultValue = getAtPath(tier.state, parsedPath);
        }

        logger.info('State fetch completed', {
          context: 'state-handler',
          userId: context.userId,
          chatId: context.chatId,
          characterId: context.characterId,
          stateContext,
          groupId: groupIdForLog,
          path,
          hasValue: resultValue !== undefined,
        });

        return {
          success: true,
          operation,
          context: stateContext,
          path,
          value: resultValue,
        };
      }

      case 'set': {
        const denied = underscoreDenied('modified');
        if (denied) return denied;

        const targetContext = stateContext || 'chat';
        const tier = await resolveTier(targetContext);
        if (!tier.ok) {
          return { success: false, operation, context: targetContext, path, error: tier.error };
        }

        const previousValue = getAtPath(tier.state, parsedPath);
        const newState = setAtPath({ ...tier.state }, parsedPath, value);
        if ((await tier.persist(newState)) === null) return refuseGone(targetContext);

        logger.info('State set completed', {
          context: 'state-handler',
          userId: context.userId,
          chatId: context.chatId,
          characterId: context.characterId,
          targetContext,
          groupId: tier.groupId,
          path,
          hadPreviousValue: previousValue !== undefined,
        });

        return {
          success: true,
          operation,
          context: targetContext,
          path,
          value,
          previousValue,
        };
      }

      case 'delete': {
        const denied = underscoreDenied('deleted');
        if (denied) return denied;

        const targetContext = stateContext || 'chat';
        const tier = await resolveTier(targetContext);
        if (!tier.ok) {
          return { success: false, operation, context: targetContext, path, error: tier.error };
        }

        const previousValue = getAtPath(tier.state, parsedPath);
        const newState = { ...tier.state };
        const deleted = deleteAtPath(newState, parsedPath);
        if (deleted && (await tier.persist(newState)) === null) return refuseGone(targetContext);

        logger.info('State delete completed', {
          context: 'state-handler',
          userId: context.userId,
          chatId: context.chatId,
          characterId: context.characterId,
          targetContext,
          groupId: tier.groupId,
          path,
          deleted,
        });

        return {
          success: true,
          operation,
          context: targetContext,
          path,
          previousValue,
        };
      }

      default:
        return {
          success: false,
          operation,
          error: `Unknown operation: ${operation}`,
        };
    }
  } catch (error) {
    if (isStoreShut(error)) {
      logger.debug('State tool refused: the store of that state takes no write', {
        context: 'state-handler', chatId: context.chatId, error: error.message,
      });
      return {
        success: false,
        operation: operationOf(input),
        error: 'That state cannot be changed right now, so nothing was saved. It can still be fetched. Do not try to change it again in this turn.',
      };
    }
    logger.error('State tool execution failed', {
      context: 'state-handler',
      userId: context.userId,
      chatId: context.chatId,
    }, toError(error));

    return {
      success: false,
      operation: operationOf(input),
      error: toolErrorMessage(error, 'Unknown error during state operation'),
    };
  }
}

/**
 * Format state results for inclusion in conversation context
 *
 * @param output - State tool output to format
 * @returns Formatted string suitable for LLM context and display
 */
export function formatStateResults(output: StateToolOutput): string {
  if (!output.success) {
    return `State Error: ${output.error || 'Unknown error'}`;
  }

  const { operation, context, path, value, previousValue } = output;
  const pathDisplay = path || '(root)';
  const contextDisplay = context ? ` [${context}]` : '';

  switch (operation) {
    case 'fetch':
      if (value === undefined) {
        return `State${contextDisplay} at "${pathDisplay}": (not set)`;
      }
      return `State${contextDisplay} at "${pathDisplay}": ${JSON.stringify(value, null, 2)}`;

    case 'set':
      if (previousValue === undefined) {
        return `State${contextDisplay} set "${pathDisplay}" to: ${JSON.stringify(value)}`;
      }
      return `State${contextDisplay} updated "${pathDisplay}": ${JSON.stringify(previousValue)} → ${JSON.stringify(value)}`;

    case 'delete':
      if (previousValue === undefined) {
        return `State${contextDisplay} delete "${pathDisplay}": (was not set)`;
      }
      return `State${contextDisplay} deleted "${pathDisplay}" (was: ${JSON.stringify(previousValue)})`;

    default:
      return `State operation completed`;
  }
}
