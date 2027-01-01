/**
 * Custom Tools API v1 (Pascal the Croupier)
 *
 * The operator's side of the felt. Characters reach for custom tools through
 * `run_custom`; the human reaches for them through the composer popup, and this
 * is the endpoint behind it.
 *
 * GET  /api/v1/chats/[id]/custom-tools
 *   - The roster the popup lists, resolved FRESH on every request. No caching:
 *     a `.tool.json` the user just edited must be live on the next popup open,
 *     and an index-invalidated cache would miss exactly those edits (see the
 *     freshness note atop `lib/pascal/custom-tools.ts`).
 *
 * GET ?action=presets&tool=<name>&asCharacterId=<id>
 *   - One tool's run presets as that character sees them: the same
 *     character → group → project → General walk the roster takes, nearest
 *     preset of a name winning, plus every store on the walk as a place to
 *     save one. See `lib/pascal/tool-preset-pool.ts`.
 *
 * GET ?action=interventions, POST ?action=intervention-preview /
 * intervention-reask / intervention-resolve
 *   - Operator intervention: read and resolve runs held for the operator.
 *     See `./interventions.ts`.
 *
 * POST /api/v1/chats/[id]/custom-tools?action=run
 *   - Run one tool at the operator's behest. Posts Pascal's outcome, and
 *     nothing else — see the note in `handleRun` on why the operator's own
 *     invocation line is not written to the transcript.
 *
 * ## Perspective
 *
 * A roster is resolved *for an invoker*, because a character-tier store shadows
 * the farther tiers — two characters in one room can hold different definitions
 * of the same tool name. The popup is the human's, and the human has no vault,
 * so GET resolves once per character participant and merges: a tool that
 * resolves identically for everyone is listed once; a tool that differs is
 * listed once per variant, each tagged with the character whose perspective
 * produced it. `asCharacterId` carries that choice back to POST.
 *
 * Even the single-variant row must name somebody, because POST consults that
 * character's fact sheet and groups. It names the operator's own played
 * character whenever one is a candidate — see `preferOperator`, and the
 * `characterLabel` it earns when none is.
 *
 * ## What is withheld
 *
 * The roll spec and the outcome table are never in the payload. The house does
 * not show the odds — the popup offers `definitionPath` and `mountName` instead,
 * so a user curious about their own tool can go read the file they wrote.
 *
 * What IS in the payload, since v4.9, is each tool's `references`: the metadata
 * keys and state paths it quotes, and whether it rolls dice or consults an
 * oracle. That is vocabulary, not odds — "this tool reads `hasAnsibleAccess`",
 * never "it succeeds when `hasAnsibleAccess` is true". See
 * `lib/pascal/tool-vocabulary.ts` for where that line is drawn.
 */

import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { withActionDispatch } from '@/lib/api/middleware/actions';
import { badRequest, notFound, successResponse, type ApiResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { isParticipantPresent, type ParticipantStatus } from '@/lib/schemas/types';
import {
  resolveCustomToolRoster,
  type CustomToolRoster,
  type DiscoveredCustomTool,
} from '@/lib/pascal/custom-tools';
import { IDENTIFIER_PATTERN, displayTitle } from '@/lib/pascal/custom-tool.types';
import { collectToolVocabulary, type ToolVocabulary } from '@/lib/pascal/tool-vocabulary';
import { runCustomTool } from '@/lib/pascal/run-service';
import { resolveToolPresetPool } from '@/lib/pascal/tool-preset-pool';
import { postProsperoCustomToolError } from '@/lib/services/prospero-notifications/writer';
import { compareTitles } from '@/lib/utils/title-sort';
import {
  handleInterventionPreview,
  handleInterventionReask,
  handleInterventionResolve,
  handleListInterventions,
} from './interventions';
import { API } from '@/lib/api/contract';
import { customToolRunSchema } from '@/lib/api/contract/schemas/chats';
import { isReadFailure, isUnreadableError } from '@/lib/database/repository-errors';
import { whileWritingLines } from '@/lib/process/closed-file-text';

const HANDLER = 'api.v1.chats.custom-tools';

/** One entry in the popup's list. Deliberately odds-free — see the file header. */
interface CustomToolListing {
  /** Identity — what `?action=run` names, and what shadowing resolved on. */
  name: string;
  /** What the popup shows. Resolved here so the client never re-derives it. */
  title: string;
  description: string;
  parameters: NonNullable<DiscoveredCustomTool['definition']['parameters']> | Record<string, never>;
  /** What this tool quotes beyond its parameters — vocabulary, never odds. */
  references: ToolVocabulary;
  defaultVisibility: 'public' | 'whisper';
  sourceTier: DiscoveredCustomTool['tier'];
  /**
   * Whose version this is, when that is not obvious: set on a per-character
   * variant, and on a shared tool that had to fall back off the operator's own
   * character. Absent means "runs as you", or a room with nobody else in it.
   */
  characterLabel?: string;
  /** Whose perspective produced this variant — POST replays it. */
  asCharacterId: string;
  /**
   * That character's vault mount — the nearest store on the preset walk, and
   * so the dialog's default place to save one. Null for a character whose
   * vault could not be resolved; presets still load from the farther tiers.
   */
  vaultMountPointId: string | null;
  definitionPath: string;
  /** Which store holds the file — Pascal's Workbench edits it by this pair. */
  mountPointId: string;
  mountName: string;
}

/** A character participant, paired with the vault that forms its 'character' tier. */
interface Perspective {
  characterId: string;
  characterName: string;
  characterMountPointId: string | null;
  /** The character's hydrated fact sheet, for `when.metadata` tests on a run. */
  metadata: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Shared resolution
// ---------------------------------------------------------------------------

/**
 * The chat's character participants, each with its vault mount.
 *
 * A character whose vault is unreachable is dropped rather than fatal: one
 * broken vault must not take the whole popup down, matching how `findAll`
 * treats the same failure. A database that does not answer is about all of
 * them, and is thrown. A request made as one character (`requiredId`) is told
 * why that one cannot be read, and not that it is absent.
 */
async function loadPerspectives(
  ctx: RequestContext,
  chatId: string,
  participants: Array<{ type: string; characterId: string; isActive?: boolean }>,
  requiredId?: string | null,
): Promise<Perspective[]> {
  const perspectives: Perspective[] = [];

  for (const participant of participants) {
    if (participant.type !== 'CHARACTER') continue;

    try {
      const character = await ctx.repos.characters.findById(participant.characterId);
      if (!character) continue;
      perspectives.push({
        characterId: character.id,
        characterName: character.name,
        characterMountPointId: character.characterDocumentMountPointId ?? null,
        // findById hydrates the vault, so the fact sheet is already in hand —
        // no second read when a run turns out to need it.
        metadata: character.metadata ?? {},
      });
    } catch (error) {
      if (isReadFailure(error) || (isUnreadableError(error) && participant.characterId === requiredId)) throw error;
      logger.warn('Custom-tool perspective dropped — character unreadable', {
        context: HANDLER,
        chatId,
        characterId: participant.characterId,
        error: getErrorMessage(error),
      });
    }
  }

  return perspectives;
}

/** Resolve the roster as one character sees it. */
async function resolveForPerspective(
  ctx: RequestContext,
  chatId: string,
  projectId: string | null,
  perspective: Perspective,
): Promise<CustomToolRoster> {
  return resolveCustomToolRoster({
    userId: ctx.user.id,
    chatId,
    characterId: perspective.characterId,
    characterMountPointId: perspective.characterMountPointId,
    projectId,
    // Availability gates are answered against this character's own sheet — the
    // same sheet the roster already resolves their vault tier through, and
    // already in hand from `loadPerspectives`.
    metadata: perspective.metadata,
  });
}

/** Two variants are the same deal when they came from the same file in the same store. */
function variantKey(entry: DiscoveredCustomTool): string {
  return `${entry.mountPointId}::${entry.definitionPath}`;
}

/**
 * The characters the operator is playing, in the order to prefer them: the one
 * they are currently typing as first, then their remaining user-controlled
 * participants in stored order.
 *
 * A removed participant is not a candidate — the operator is not playing them
 * any more, whatever the roster still resolves through them.
 */
function operatorCharacterIds(
  participants: Array<{
    id: string;
    type: string;
    characterId: string;
    controlledBy?: string;
    status?: ParticipantStatus;
  }>,
  activeTypingParticipantId: string | null | undefined,
): string[] {
  const own = participants.filter(
    (p) =>
      p.type === 'CHARACTER' &&
      p.controlledBy === 'user' &&
      isParticipantPresent(p.status ?? 'active'),
  );
  const active = own.find((p) => p.id === activeTypingParticipantId);
  const ordered = active ? [active, ...own.filter((p) => p !== active)] : own;
  return ordered.map((p) => p.characterId);
}

/**
 * Choose whose perspective an otherwise-arbitrary choice is made from.
 *
 * When every character resolves a tool to the same file the perspective decides
 * nothing about *which* deal is dealt — but it still decides whose fact sheet
 * the `when.metadata` tests read and whose groups a `$state` reference resolves
 * through. "Arbitrary" must therefore not mean "whoever happens to be first"
 * while one of the candidates is the person actually pressing the button.
 *
 * Falls back to stored order, and says so, when none of the operator's own
 * characters is a candidate: an all-LLM room, or a tool whose availability gate
 * their character did not pass.
 */
function preferOperator<T>(
  candidates: T[],
  characterIdOf: (candidate: T) => string,
  operatorIds: string[],
): { chosen: T; isOperator: boolean } {
  for (const characterId of operatorIds) {
    const hit = candidates.find((candidate) => characterIdOf(candidate) === characterId);
    if (hit) return { chosen: hit, isOperator: true };
  }
  return { chosen: candidates[0], isOperator: false };
}


// ---------------------------------------------------------------------------
// GET — the roster
// ---------------------------------------------------------------------------

async function handleList(
  _req: Request,
  ctx: RequestContext,
  { id }: { id: string },
): Promise<ApiResponse> {
  const chat = await ctx.repos.chats.findById(id);
  if (!chat) return notFound('Chat');

  const perspectives = await loadPerspectives(ctx, id, chat.participants);
  if (perspectives.length === 0) {
    logger.debug('Custom-tool roster empty — chat has no readable character participants', {
      context: HANDLER,
      chatId: id,
    });
    return successResponse({ tools: [], errors: [] });
  }

  const projectId = chat.projectId ?? null;
  const operatorIds = operatorCharacterIds(chat.participants, chat.activeTypingParticipantId);

  // One roster per character. Errors are unioned by (mount, path) so the same
  // broken file seen from four perspectives earns one badge, not four.
  const byName = new Map<string, Array<{ perspective: Perspective; entry: DiscoveredCustomTool }>>();
  const errorsByKey = new Map<string, CustomToolRoster['errors'][number]>();
  const droppedForCap = new Set<string>();

  for (const perspective of perspectives) {
    const roster = await resolveForPerspective(ctx, id, projectId, perspective);

    for (const [name, entry] of roster.tools) {
      const bucket = byName.get(name) ?? [];
      bucket.push({ perspective, entry });
      byName.set(name, bucket);
    }
    for (const error of roster.errors) {
      errorsByKey.set(`${error.mountPointId}::${error.definitionPath}`, error);
    }
    for (const name of roster.droppedForCap) droppedForCap.add(name);
  }

  const tools: CustomToolListing[] = [];

  for (const [name, sightings] of byName) {
    const distinct = new Set(sightings.map((s) => variantKey(s.entry)));

    if (distinct.size === 1) {
      // Everyone resolves the same file: one row. The perspective picks no
      // variant here, but it is still whose sheet a run consults, so it goes to
      // the operator's own played character rather than to whoever the
      // participants array happens to lead with.
      const { chosen, isOperator } = preferOperator(
        sightings,
        (s) => s.perspective.characterId,
        operatorIds,
      );
      // Unlabelled when it runs as the operator themselves, or when the room
      // holds one character and there is nothing to disambiguate. Otherwise the
      // row names the character it will run as: a run that borrows somebody
      // else's secrets should say whose before the operator commits to it.
      const label =
        isOperator || perspectives.length === 1 ? undefined : chosen.perspective.characterName;
      tools.push(buildListing(chosen.entry, chosen.perspective, label));
      continue;
    }

    // The name means different things to different characters. Each distinct
    // file earns its own row, labelled — collapsing them would show the user a
    // tool that is not the one their character would actually reach for.
    const seen = new Set<string>();
    for (const { perspective, entry } of sightings) {
      const key = `${variantKey(entry)}::${perspective.characterId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tools.push(buildListing(entry, perspective, perspective.characterName));
    }
  }

  // Sorted by what the popup shows, not by the identity behind it — a list
  // ordered on a key the reader cannot see reads as unordered.
  tools.sort((a, b) => compareTitles(a.title, b.title) || (a.characterLabel ?? '').localeCompare(b.characterLabel ?? ''));

  const errors = [...errorsByKey.values()];

  logger.debug('Custom-tool roster resolved for the operator', {
    context: HANDLER,
    chatId: id,
    perspectives: perspectives.length,
    tools: tools.length,
    errors: errors.length,
    droppedForCap: droppedForCap.size,
  });

  return successResponse({
    tools,
    errors,
    ...(droppedForCap.size > 0 ? { droppedForCap: [...droppedForCap] } : {}),
  });
}

function buildListing(
  entry: DiscoveredCustomTool,
  perspective: Perspective,
  characterLabel: string | undefined,
): CustomToolListing {
  return {
    name: entry.definition.name,
    title: displayTitle(entry.definition),
    description: entry.definition.description,
    parameters: entry.definition.parameters ?? {},
    references: collectToolVocabulary(entry.definition),
    defaultVisibility: entry.definition.defaultVisibility ?? 'public',
    sourceTier: entry.tier,
    ...(characterLabel ? { characterLabel } : {}),
    asCharacterId: perspective.characterId,
    vaultMountPointId: perspective.characterMountPointId,
    definitionPath: entry.definitionPath,
    mountPointId: entry.mountPointId,
    mountName: entry.mountName,
  };
}

// ---------------------------------------------------------------------------
// GET ?action=presets — one tool's run presets, walked like the roster
// ---------------------------------------------------------------------------

async function handlePresets(
  req: Request,
  ctx: RequestContext,
  { id }: { id: string },
): Promise<ApiResponse> {
  const url = new URL(req.url);
  const toolName = url.searchParams.get('tool') ?? '';
  const asCharacterId = url.searchParams.get('asCharacterId');
  if (!IDENTIFIER_PATTERN.test(toolName)) {
    return badRequest('A valid custom tool name is required');
  }

  const chat = await ctx.repos.chats.findById(id);
  if (!chat) return notFound('Chat');

  const perspectives = await loadPerspectives(ctx, id, chat.participants, asCharacterId);
  // The same choice POST makes, so the presets listed are the ones the run
  // they fill in will be made from.
  const perspective = asCharacterId
    ? perspectives.find((p) => p.characterId === asCharacterId)
    : perspectives.length > 0
      ? preferOperator(
          perspectives,
          (p) => p.characterId,
          operatorCharacterIds(chat.participants, chat.activeTypingParticipantId),
        ).chosen
      : undefined;
  if (!perspective) {
    return badRequest(
      asCharacterId
        ? `No character participant with id ${asCharacterId} is in this chat`
        : 'This chat has no character whose presets could be read',
    );
  }

  const pool = await resolveToolPresetPool({
    userId: ctx.user.id,
    characterId: perspective.characterId,
    characterMountPointId: perspective.characterMountPointId,
    projectId: chat.projectId ?? null,
    toolName,
  });

  logger.debug('Custom-tool presets listed for the operator', {
    context: HANDLER,
    chatId: id,
    tool: toolName,
    characterId: perspective.characterId,
    presets: pool.presets.length,
    stores: pool.stores.length,
  });

  return successResponse(pool);
}

// ---------------------------------------------------------------------------
// POST ?action=run — the deal
// ---------------------------------------------------------------------------

async function handleRun(
  req: Request,
  ctx: RequestContext,
  { id }: { id: string },
): Promise<ApiResponse> {
  const body = customToolRunSchema.parse(await req.json());

  const chat = await ctx.repos.chats.findById(id);
  if (!chat) return notFound('Chat');

  const perspectives = await loadPerspectives(ctx, id, chat.participants, body.asCharacterId);
  if (perspectives.length === 0) {
    return badRequest('This chat has no character whose perspective a custom tool could be run from');
  }

  // A run that names nobody still has to resolve the roster through someone's
  // vault tier, so it uses the same preference GET does. It consults no fact
  // sheet either way (see the metadata note below) — this only decides which
  // definition of a shadowed name gets dealt.
  const perspective = body.asCharacterId
    ? perspectives.find((p) => p.characterId === body.asCharacterId)
    : preferOperator(
        perspectives,
        (p) => p.characterId,
        operatorCharacterIds(chat.participants, chat.activeTypingParticipantId),
      ).chosen;
  if (!perspective) {
    return badRequest(`No character participant with id ${body.asCharacterId} is in this chat`);
  }

  const roster = await resolveForPerspective(ctx, id, chat.projectId ?? null, perspective);

  const entry = roster.tools.get(body.tool);
  if (!entry) {
    const available = [...roster.tools.keys()];
    logger.debug('Manual custom-tool run named an unknown tool', {
      context: HANDLER,
      chatId: id,
      tool: body.tool,
      available,
    });
    return badRequest(
      available.length > 0
        ? `Unknown custom tool "${body.tool}". Available: ${available.join(', ')}`
        : `Unknown custom tool "${body.tool}". This chat has no custom tools available.`,
    );
  }

  // A private run is whispered to the OPERATOR's userId — a UUID that is not a
  // participant id, so every character's context filter excludes it while the
  // "show all whispers" toggle still reveals it to the human. This mirrors how
  // a user-initiated private Prospero run targets itself
  // (server/routes/v1/chats/[id]/actions/run-tool.ts).
  //
  // Metadata comes from the character the run is made AS. The popup always
  // names one (every listing carries an `asCharacterId`, labelled or not), so
  // in practice a popup run consults that character's sheet — consistent with
  // the roster itself, which already resolved through that character's vault
  // tier. A run that names nobody is one nobody made: it rolls against an empty
  // sheet (and an empty progress sheet), every metadata test declines, the
  // catch-all answers, its group tier is skipped, and its metadata effects
  // write to nobody — an unattributed operator roll must not borrow, or edit,
  // an arbitrary participant's secrets.
  //
  // Pascal's announcement is the ONLY thing posted for a manual run, and it is
  // identical to the one a character's roll produces — the transcript does not
  // record that the operator was the one who reached for the tool, nor what
  // they set. A companion USER message ("*I ran unlock (scale: 1)*") used to
  // publish exactly that: the human's hand on the scale, from which a character
  // could infer the roll was arranged. The deal itself is the shared run
  // service's (lib/pascal/run-service.ts).
  // A scope of its own, for the mark of an outcome that drew on a file closed to embedding.
  const outcome = await whileWritingLines(() => runCustomTool({
    userId: ctx.user.id,
    chatId: id,
    chat,
    entry,
    parameters: body.parameters ?? null,
    private: body.private,
    characterId: body.asCharacterId ? perspective.characterId : null,
    metadata: body.asCharacterId ? perspective.metadata : {},
    whisperTargetIds: [ctx.user.id],
    invokedBy: 'user',
    // The operator set this run's parameters themselves; it is never held.
    mayHold: false,
    callerParticipantId: null,
  }));

  if (outcome.ok === 'vetoed') {
    // Unreachable (`mayHold: false`), but a veto is never an error to report.
    return successResponse({ messages: [], result: null });
  }

  if (!outcome.ok) {
    // Pascal never announces a run that did not happen — the failure is
    // Prospero's to report.
    logger.debug('Manual custom-tool run refused', {
      context: HANDLER,
      chatId: id,
      tool: body.tool,
      reason: outcome.reason,
    });
    await postProsperoCustomToolError({
      chatId: id,
      toolName: body.tool,
      reason: outcome.reason,
      whisper: outcome.whisper,
      callerParticipantId: outcome.whisper ? ctx.user.id : null,
    });
    return badRequest(outcome.reason);
  }

  const { result, posted: pascalMessage } = outcome;
  const whispered = result.visibility === 'whisper';

  logger.info('[Pascal] Manual custom-tool run completed', {
    context: HANDLER,
    chatId: id,
    tool: result.tool,
    state: result.state,
    whispered,
  });

  return successResponse({
    messages: pascalMessage ? [pascalMessage] : [],
    result: {
      tool: result.tool,
      value: result.value,
      state: result.state,
      message: result.message,
      whispered,
    },
  });
}

export const GET = createContextParamsHandler<{ id: string }>(
  withActionDispatch(API['/api/v1/chats/[id]/custom-tools'].GET, { interventions: handleListInterventions, presets: handlePresets }, handleList),
);

export const POST = createContextParamsHandler<{ id: string }>(
  withActionDispatch(API['/api/v1/chats/[id]/custom-tools'].POST, {
    run: handleRun,
    'intervention-preview': handleInterventionPreview,
    'intervention-reask': handleInterventionReask,
    'intervention-resolve': handleInterventionResolve,
  }),
);
