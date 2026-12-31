/**
 * Run Custom Tool Handler
 *
 * Executes one of Pascal's user-authored pseudo-tools on a model's behalf:
 * resolve the roster, look the tool up, roll it server-side, and let Pascal
 * announce the outcome.
 *
 * The model receives a compact result — it needs to know what happened in order
 * to narrate it — but the visible artifact is Pascal's own message, which the
 * model did not write. A failure therefore cannot be narrated into a success,
 * and regenerating the reply does not re-roll.
 *
 * Job-child safe: the roll and the outcome evaluation are pure computation, and
 * the single write goes through the buffered `getRepositories()` proxy. Nothing
 * here reads back what it just wrote.
 */

import { turnContainersOf, type WardrobeTurnContainers } from '@/lib/wardrobe/turn-containers';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { toolFailureText } from '@/lib/tool-failure';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveCustomToolRoster, type DiscoveredCustomTool } from '@/lib/pascal/custom-tools';
import { runCustomTool, type RunCustomToolOutcome } from '@/lib/pascal/run-service';
import { postProsperoCustomToolError } from '@/lib/services/prospero-notifications/writer';
import { vetoResultFor } from '@/lib/pascal/intervention/veto-result';
import type { MessageEvent } from '@/lib/schemas/chat.types';
import { validateRunCustomInput, type RunCustomToolInput, type RunCustomToolOutput } from '../run-custom-tool';

const CONTEXT = 'run-custom-handler';

/**
 * Context required for run_custom execution.
 */
export interface RunCustomToolContext {
  /** User ID for ownership and logging. */
  userId: string;
  /** Chat the roll belongs to. */
  chatId: string;
  /** The rolling character — their vault is the 'character' tier. */
  characterId?: string | null;
  /** Fast path for the character's vault; the group tier still needs characterId. */
  characterMountPointId?: string | null;
  /** Active project, for the 'project' tier. */
  projectId?: string | null;
  /** The caller's participant id — the whisper target for a private roll. */
  callerParticipantId?: string | null;
  /**
   * Optional sink for the posted Pascal message, so the caller can surface it
   * over SSE the instant it lands rather than waiting for the post-turn refetch.
   */
  onPosted?: (message: MessageEvent) => void;
  /**
   * The turn's wardrobe containers, so a tool's `wardrobe` effect joins the
   * turn's single Aurora announcement and history entry alongside any
   * `wardrobe_wear` call. The effects applier supplies the `'pascal'` provenance.
   */
  pendingWardrobeAnnouncements?: Set<string>;
  pendingWardrobeHistory?: WardrobeTurnContainers['pendingWardrobeHistory'];
  pendingInventoryAnnouncements?: WardrobeTurnContainers['pendingInventoryAnnouncements'];
}

/** Shape the failure the same way whether it was a bad input or a bad roll. */
function failure(error: string, tool?: string): RunCustomToolOutput {
  return { success: false, ...(tool ? { tool } : {}), error };
}

/**
 * Post the Prospero error bubble for a failed run and return the model's result.
 *
 * Pascal only ever announces genuine outcomes, so a failure is Prospero's to
 * report — there is no Pascal message for a roll that never happened.
 */
async function reportFailure(
  context: RunCustomToolContext,
  toolName: string,
  reason: string,
  whisper: boolean
): Promise<RunCustomToolOutput> {
  logger.warn('Custom tool run failed', {
    context: CONTEXT,
    userId: context.userId,
    chatId: context.chatId,
    tool: toolName,
    reason,
  });

  await postProsperoCustomToolError({
    chatId: context.chatId,
    toolName,
    reason,
    whisper,
    callerParticipantId: context.callerParticipantId ?? null,
  });

  return failure(reason, toolName);
}

/**
 * Whether the caller may be told the chat is a game: a user-controlled seat, or
 * a character granted `systemTransparency` (resolved as Carina resolves an
 * asker's). Any failed read counts as plain, so a failure can never tell a
 * character it is in a game.
 */
async function callerKnowsItIsAGame(context: RunCustomToolContext): Promise<boolean> {
  try {
    const repos = getRepositories();
    if (context.callerParticipantId) {
      const chat = await repos.chats.findById(context.chatId);
      const seat = chat?.participants.find((p) => p.id === context.callerParticipantId);
      if (seat?.controlledBy === 'user') return true;
    }
    if (!context.characterId) return false;
    const character = await repos.characters.findByIdRaw(context.characterId);
    return character?.systemTransparency === true;
  } catch (error) {
    logger.debug('run_custom veto: caller transparency unreadable, treating as plain', {
      context: CONTEXT,
      chatId: context.chatId,
      error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * Execute the run_custom tool.
 */
export async function executeRunCustomTool(
  input: unknown,
  context: RunCustomToolContext
): Promise<RunCustomToolOutput> {
  const parsed = validateRunCustomInput(input);
  if (!parsed) {
    logger.warn('run_custom validation failed', { context: CONTEXT, userId: context.userId, input });
    return failure('Invalid input: `tool` must be the name of an available custom tool.');
  }

  const { tool: toolName, parameters, private: isPrivate } = parsed;


  // The rolling character's fact sheet, read BEFORE the roster: availability
  // gates are answered against it, so a tool the sheet disqualifies is never
  // even listed. `findById` hydrates the vault, and throws
  // CharacterVaultUnavailableError when that vault is broken — which lands on
  // the same Prospero error bubble as any other refused run, since neither a
  // gate nor a table that consults metadata can honestly be dealt without it.
  // One clock reading for the whole run — the gate, the sheet `when.progress`
  // tests, `{{now}}`, and the `updatedAt` the applier stamps all use it, so a
  // tool cannot see one instant and record another.
  const nowMs = Date.now();

  let metadata: Record<string, unknown> = {};
  if (context.characterId) {
    try {
      const character = await getRepositories().characters.findById(context.characterId);
      metadata = character?.metadata ?? {};
    } catch (error) {
      return reportFailure(
        context,
        toolName,
        `the rolling character's vault could not be read: ${toolFailureText(error, 'run_custom')}`,
        // No definition in hand yet, so its `defaultVisibility` is unknowable:
        // only an explicit `private: true` can whisper this one.
        isPrivate === true
      );
    }
  }

  // Resolved fresh: a definition added or edited mid-chat is live on this call.
  const roster = await resolveCustomToolRoster({
    userId: context.userId,
    chatId: context.chatId,
    characterId: context.characterId ?? null,
    characterMountPointId: context.characterMountPointId ?? null,
    projectId: context.projectId ?? null,
    metadata,
  });

  const entry: DiscoveredCustomTool | undefined = roster.tools.get(toolName);
  if (!entry) {
    const available = [...roster.tools.keys()];
    // A name the model invented, or a file the user just deleted. Either way
    // this is not worth an error bubble in the transcript — tell the model.
    logger.warn('run_custom named an unknown tool', {
      context: CONTEXT,
      chatId: context.chatId,
      tool: toolName,
      available,
      incomplete: roster.incomplete === true,
    });
    const others = available.length ? `Available: ${available.join(', ')}.` : roster.incomplete ? '' : 'This scene has none.';
    return failure(
      (roster.incomplete
        ? `The custom tool "${toolName}" was not found, but some custom tools could not be read just now, and it may be one of them. ${others}`
        : `No custom tool named "${toolName}". ${others}`).trim(),
      toolName
    );
  }

  // The deal itself — cascade, roll, effects, Pascal's post — is the shared
  // run service's (lib/pascal/run-service.ts); this entrance only resolves the
  // roster from the caller's perspective and reports back to the model.
  let outcome: RunCustomToolOutcome;
  try {
    outcome = await runCustomTool({
      userId: context.userId,
      chatId: context.chatId,
      entry,
      parameters: parameters ?? null,
      private: isPrivate,
      characterId: context.characterId ?? null,
      metadata,
      // A private roll is whispered to the rolling character alone: every other
      // participant's context excludes it. The human operator sees it
      // regardless — Pascal is one of the operator-facing senders the Salon's
      // whisper filter exempts (see lib/ui/salon/whisper-visibility.ts).
      whisperTargetIds: context.callerParticipantId ? [context.callerParticipantId] : null,
      invokedBy: 'llm',
      mayHold: true,
      callerParticipantId: context.callerParticipantId ?? null,
      nowMs,
      ...turnContainersOf(context),
    });
  } catch (error) {
    const whisper = isPrivate ?? entry.definition.defaultVisibility === 'whisper';
    return reportFailure(context, toolName, toolFailureText(error, 'run_custom'), whisper);
  }

  if (outcome.ok === 'vetoed') {
    // The operator set the table aside. No Prospero bubble — nothing failed —
    // and nothing in the result says a run was held or by whom (spec I13).
    const transparent = await callerKnowsItIsAGame(context);
    logger.info('run_custom set aside by the operator', {
      context: CONTEXT,
      chatId: context.chatId,
      tool: toolName,
      transparent,
    });
    return failure(vetoResultFor(transparent), toolName);
  }

  if (!outcome.ok) {
    return reportFailure(context, toolName, outcome.reason, outcome.whisper);
  }

  const { result, posted } = outcome;
  const whispered = result.visibility === 'whisper';

  if (posted) {
    context.onPosted?.(posted);
  } else {
    // The roll was real but the announcement did not land. Say so rather than
    // letting the model narrate an outcome the transcript has no record of.
    return reportFailure(
      context,
      toolName,
      'the outcome could not be posted to the chat',
      whispered
    );
  }

  logger.info('Custom tool run completed', {
    context: CONTEXT,
    userId: context.userId,
    chatId: context.chatId,
    tool: result.tool,
    tier: entry.tier,
    rollForm: result.rollForm,
    value: result.value,
    state: result.state,
    outcomeIndex: result.outcomeIndex,
    whispered,
  });

  return {
    success: true,
    tool: result.tool,
    value: result.value,
    state: result.state,
    message: result.message,
    whispered,
    ...(outcome.notApplied ? { notApplied: outcome.notApplied } : {}),
  };
}

/**
 * Format a run_custom result for the model's context.
 *
 * Deliberately terse: the model already has the outcome message, and Pascal's
 * bubble is what the scene reads.
 */
export function formatRunCustomResults(output: RunCustomToolOutput): string {
  if (!output.success) {
    return `Custom tool error: ${output.error || 'Unknown error'}`;
  }
  const whisper = output.whispered ? ' (whispered — only you saw this)' : '';
  const undone = output.notApplied ? `\n${output.notApplied}` : '';
  return `${output.tool}: ${output.message} [${output.state}]${whisper}${undone}`;
}
