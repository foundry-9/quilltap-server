/**
 * Image Generation Tool Execution Handler
 * Handles execution of image generation tool calls from LLMs
 */

import { getRepositories } from '@/lib/repositories/factory';
import { guardLanternStore, writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge';

import { createImageProvider } from '@/lib/llm/plugin-factory';
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded';
import { describeKeyFailure, resolveProfileApiKey } from '@/lib/profiles/resolve-api-key';
import { trackActivity } from '@/lib/background-jobs/activity-registry';
import { getImageProviderConstraints } from '@/lib/plugins/provider-registry';
import { resolveProfileLoras } from '@/lib/image-gen/params-builder';
import { decodeProviderImage, makeLoggedImageAttempt, type DecodedProviderImage, type ImageAttempt } from '@/lib/image-gen/image-attempt';
import { NoPicturesError, storeEachPicture } from '@/lib/image-gen/store-each';
import { linkMetaForGenerated, type GeneratedPicture } from '@/lib/files/generated-file-row';
import { storedFileUrl } from '@/lib/files/stored-file-ref';
import type { GenerationModeration } from '@/lib/schemas/mount-index.types';
import type { ImageGenParams, ImageOrientation } from '@quilltap/plugin-sdk';
import {
  ImageGenerationToolInput,
  ImageGenerationToolOutput,
  GeneratedImageResult,
  validateImageGenerationInput,
} from '@/lib/tools/image-generation-tool';
import { preparePromptExpansion, buildExpansionContext, parsePlaceholders, resolvePlaceholders } from '@/lib/image-gen/prompt-expansion';
import { craftImagePrompt, extractRoomConversation, type ChatMessage } from '@/lib/memory/cheap-llm-tasks';
import { buildCheapLLMConfig, resolveUncensoredCheapLLMSelection, type CheapLLMSelection, selectionFromProfile } from '@/lib/llm/cheap-llm';
import { resolveCheapLLMSelectionForUser, selectCheapLLMFromProfiles } from '@/lib/llm/cheap-llm-user-selection';
import type { CheapLLMSettings } from '@/lib/schemas/settings.types';
import type { ChatMetadata, ImageProfile } from '@/lib/schemas/types';
import {
  equippedWardrobeItemsForAppearance,
  resolveCharacterAppearances,
  sanitizeAppearancesIfNeeded,
  type AppearanceResolutionInput,
  type ResolvedCharacterAppearance,
} from '@/lib/image-gen/appearance-resolution';
import { logger } from '@/lib/logger';
import { getInheritedTags } from '@/lib/files/tag-inheritance';
import { getErrorMessage } from '@/lib/error-utils';
import { toolErrorMessage, toolFailureText } from '@/lib/tool-failure';
import {
  resolveConciergeSettings,
  type ResolvedConciergePolicy,
} from '@/lib/concierge/resolver';
import { shouldUseUncensoredRoute, type ConciergeState } from '@/lib/concierge/chat-override';
import {
  classifyContent as classifyDangerousContent,
} from '@/lib/services/dangerous-content/gatekeeper.service';
import { resolveImageProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service';
import { isUncensoredImageProfile } from '@/lib/services/dangerous-content/understudy';
import {
  generateImageWithConciergeFailover,
  getConciergeTrail,
} from '@/lib/services/dangerous-content/image-failover';
import type { RouteAttempt, RouteAttemptVia } from '@/lib/schemas/chat.types';
import { postLanternImageNotification, readLanternImageAlert } from '@/lib/services/lantern-notifications/writer';
import { nameOfSeatNow } from '@/lib/chat/speaker-names';
import { loadOutwardCast, ROOM_VIEWER } from '@/lib/characters/outward';
import { resolveProjectMountPointIdsForChat } from '@/lib/mount-index/tiered-mount-pool';
import {
  resolveAesthetic,
  resolveDepictionGuidelines,
  getProjectOfficialMountPointId,
} from '@/lib/image-gen/aesthetic';
import { isImageGuidanceUnreadableError, readGuidance } from '@/lib/image-gen/guidance-error';
import { appendKnownThings, loadImageAtlasView, personTerms, resolveAtlasImageReferences, resolveAtlasPlaceholders, type KnownThing } from '@/lib/atlas/image-reference';
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings, type InstanceSettings } from '@/lib/instance-settings';
import { applyParameterOverrides } from '@/lib/image-gen/parameter-overrides';
import { describeImageFailure } from '@/lib/image-gen/failure-detail';
import { lostPicturesNote, type ImageFailureKind, type ImageGenerationStage } from '@/lib/image-gen/generation-record';
import { prepareScenePicture } from '@/lib/services/scene-picture/prepare';
import { isParticipantPresent } from '@/lib/schemas/chat.types';

/** The part of a chat the Concierge reads: its state. */
type ConciergeChat = { conciergeMode?: ConciergeState | null; chatType?: string | null };

/**
 * Execution context for image generation tool
 */
export interface ImageToolExecutionContext {
  userId: string;
  profileId: string;
  chatId?: string;
  /** ID of the participant calling the tool (for resolving {{me}}) */
  callingParticipantId?: string;
  /**
   * True when the user asked directly (the Generate Image dialog) and not a
   * character's tool call. `callingParticipantId` is then the seat the user
   * speaks from, so `{{me}}` is the user's own character, and the Lantern's
   * notice still credits the storyteller, as for any request the user makes.
   */
  userRequested?: boolean;
  /**
   * How `profileId` came to be asked. `'concierge'` when the operator's "Try
   * uncensored" already put the Concierge's uncensored understudy in the chair
   * (`retry-image-uncensored`); absent for an ordinary call, where the trail
   * says `'concierge'` only if a pre-flight reroute swapped the profile.
   */
  primaryVia?: RouteAttemptVia;
  /**
   * Whether the pictures are filed for `chatId` (its subject, its tags, the
   * Lantern's notice) as they are made. Default true. The Generate Image
   * dialog passes false (#593): a picture there is the chat's only once the
   * user keeps it (`POST /api/v1/chats/[id]?action=keep-generated-images`);
   * one left unchosen stays where the home page generator's pictures go.
   * `chatId` is still read for everything else — the cast, the Concierge's
   * state, the scene.
   */
  fileForChat?: boolean;
  /**
   * The Generate Image dialog's options for this one picture (#592), laid
   * over the profile's stored `parameters` (`applyParameterOverrides`). They
   * apply to the profile asked for and never to a Concierge understudy,
   * which paints with its own.
   */
  parameterOverrides?: Record<string, unknown>;
  /**
   * "Use the scene" (#594): the prompt is the brief, and the picture is
   * built from the chat's present scene the way a story background is
   * (`prepareScenePicture`). Needs `chatId`.
   */
  useScene?: boolean;
  /** Told each stage as it is entered (#595): the route relays it on the progress bus. */
  onStage?: (stage: ImageGenerationStage) => void;
  /**
   * Image profiles that already refused this picture ("Try uncensored" passes
   * the refused tool row's trail): the Concierge's understudy, should
   * `profileId` refuse too, is never one of them (#680).
   */
  excludeImageProfileIds?: readonly string[];
}

/**
 * Error class for image generation failures
 */
export class ImageGenerationError extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'ImageGenerationError';
  }
}

/**
 * Resolve the display name of the character/persona calling a tool, or return
 * "the storyteller" when the user invoked it directly (no participantId). Reads
 * from the chat the caller already loaded, never `chats` again (#697).
 */
async function resolveRequesterName(
  chat: Pick<ChatMetadata, 'id' | 'participants'>,
  callingParticipantId: string | undefined
): Promise<string> {
  if (!callingParticipantId) {
    return 'the storyteller';
  }
  try {
    const participant = chat.participants.find(p => p.id === callingParticipantId);
    if (!participant?.characterId) return 'the storyteller';
    const inForce = await nameOfSeatNow(chat, callingParticipantId);
    if (inForce) return inForce;
    const character = await getRepositories().characters.findById(participant.characterId);
    return character?.name || 'the storyteller';
  } catch {
    return 'the storyteller';
  }
}

/**
 * How the pictures are filed for their chat: its tags, who the Lantern's
 * notice credits, and whether the notice is posted at all.
 */
interface ChatFiling {
  chatId: string;
  tags: string[];
  requesterName: string;
  alertEnabled: boolean;
}

/**
 * Everything filing a picture for its chat reads, read once, before the
 * generation writes anything. In an autonomous turn's job child a read of
 * `chats` after the job's own buffered writes (a picture's Lantern notice,
 * the next picture's filing) sees the pre-job snapshot and trips the
 * read-your-writes warning (#697, as #693 for the job handlers); the writer
 * then gets `alertEnabled` and reads neither `chats` nor `projects`.
 *
 * Null when the pictures are not filed for a chat. A chat that could not be
 * loaded still has its pictures linked to it, with no inherited tags and no
 * notice, as before.
 */
async function prepareChatFiling(
  chat: ChatMetadata | null,
  chatId: string | undefined,
  callingParticipantId: string | undefined,
  fileForChat: boolean,
): Promise<ChatFiling | null> {
  if (!chatId || !fileForChat) {
    logger.debug('[ImageGeneration] Pictures not filed for a chat', { chatId: chatId ?? null, fileForChat });
    return null;
  }
  const tags = chat ? await getInheritedTags([chatId]) : [];
  const requesterName = chat ? await resolveRequesterName(chat, callingParticipantId) : 'the storyteller';
  const alertEnabled = chat ? await readLanternImageAlert(chat) : false;
  logger.debug('[ImageGeneration] Chat filing read ahead of the generation\'s writes', {
    chatId,
    chatLoaded: !!chat,
    tagCount: tags.length,
    alertEnabled,
  });
  return { chatId, tags, requesterName, alertEnabled };
}

/**
 * Save generated image to storage and database
 */
async function saveGeneratedImage(
  decoded: DecodedProviderImage,
  userId: string,
  filing: ChatFiling | null,
  metadata: {
    prompt: string;
    revisedPrompt?: string;
    model: string;
    provider: string;
    /** The Concierge's call sheet, when the picture was refused on the way. */
    routeTrail?: RouteAttempt[];
    /** How the answering profile came to draw it (`generationModerationOf`). */
    moderation?: GenerationModeration;
  }
): Promise<GeneratedImageResult> {
  try {
    const { buffer, mimeType: finalMimeType, filename: originalFilename } = decoded;

    const chatId = filing?.chatId;
    const linkedTo = chatId ? [chatId] : [];

    // Generic image-tool output goes into the Lantern Backgrounds mount under
    // `tool/`. The bridge refuses, with the reason, when the store cannot take
    // it, and nothing leaks into the catch-all _general/ space.
    // The chat's tags, inherited and read before any write (prepareChatFiling).
    const inheritedTags = filing?.tags ?? [];
    const picture: GeneratedPicture = {
      width: decoded.width,
      height: decoded.height,
      linkedTo,
      tags: inheritedTags,
      generation: {
        prompt: metadata.prompt,
        model: metadata.model,
        revisedPrompt: metadata.revisedPrompt,
      },
      generationModeration: metadata.moderation ?? null,
    };
    // The link's meta and subjects ride with the bytes (over host-RPC in an
    // autonomous turn's job child) and land beside the link in the parent
    // (refactor 4.17 Phase 7).
    const written = await writeLanternBackgroundToMountStore({
      filename: originalFilename,
      content: buffer,
      contentType: finalMimeType,
      subfolder: 'tool',
      ...linkMetaForGenerated(picture),
    });

    // The picture is addressed by the link the bridge wrote (refactor 4.17,
    // Phase 3), and the link and its meta are its only record: no `files`
    // row (Phase 8 part 2). The tool result, its URLs and the Lantern's
    // notice all carry the link id. In an autonomous turn's job child the
    // bridge ran over host-RPC, so the link id is real. The bridge may have
    // transcoded the bytes (bitmaps → WebP), so the result reports what it
    // stored, not the input's type and size.
    const linkId = written.linkId;
    const filepath = storedFileUrl(linkId);
    logger.debug('[ImageGeneration] Generated image stored', { linkId, chatId: chatId ?? null });

    if (filing) {
      await postLanternImageNotification({
        chatId: filing.chatId,
        linkId,
        kind: { kind: 'character-image', requesterName: filing.requesterName },
        routeTrail: metadata.routeTrail,
        alertEnabled: filing.alertEnabled,
      });
    }

    return {
      id: linkId,
      url: `/api/v1/images/${linkId}`,
      filename: originalFilename,
      revisedPrompt: metadata.revisedPrompt,
      filepath,
      mimeType: written.storedMimeType,
      size: written.sizeBytes,
      width: decoded.width ?? undefined,
      height: decoded.height ?? undefined,
      sha256: written.sha256,
    };
  } catch (error) {
    // The reason goes in the message, which is all that the callers show.
    throw new ImageGenerationError(
      'STORAGE_ERROR',
      `Failed to save generated image: ${toolFailureText(error, 'generate_image')}`,
    );
  }
}

/**
 * The orientation this call should resolve, or undefined to leave the merged
 * `size` / `aspectRatio` alone.
 *
 * Orientation outranks any raw size in the builder, by design — a caller asking
 * for a shape means the shape, not a string. But defaulting an *absent*
 * orientation to `'square'` made that precedence unconditional, so a `size` the
 * model passed was always overwritten by square's 1024x1024 and the tool's
 * `size` parameter could never do anything. Square stays the default only when
 * the model named no size of its own.
 *
 * Exported for the regression test that pins this precedence (bug 149).
 */
export function requestedOrientation(
  input: ImageGenerationToolInput,
  profileParameters?: Record<string, unknown> | null,
): ImageOrientation | undefined {
  if (input.orientation) {
    return input.orientation;
  }
  if (input.size) {
    return undefined;
  }
  // The Generate Image dialog shows the profile's size and aspect ratio and
  // lets them be changed (#592); a shape the profile carries is the one the
  // user saw, so it is not squared over. Only the dialog passes the profile's
  // parameters here.
  if (profileParameters && (isSetShape(profileParameters.size) || isSetShape(profileParameters.aspectRatio))) {
    return undefined;
  }
  return 'square';
}

function isSetShape(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Turn the tool's own input into the override slice the shared builder takes.
 *
 * The builder owns the merge semantics; this only translates vocabulary
 * (`count` -> `n`) so the tool's schema and `ImageGenParams` can keep their
 * own names.
 */
function toolInputOverrides(
  input: ImageGenerationToolInput,
): Partial<Omit<ImageGenParams, 'prompt' | 'loras' | 'profileParameters'>> {
  return {
    negativePrompt: input.negativePrompt,
    n: input.count,
    size: input.size,
    aspectRatio: input.aspectRatio,
    quality: input.quality,
    style: input.style,
  };
}

/**
 * Validate and load image profile with error handling
 */
async function loadAndValidateProfile(
  profileId: string
): Promise<{ success: boolean; profile?: any; output?: ImageGenerationToolOutput }> {
  try {
    const repos = getRepositories();
    const imageProfile = await repos.imageProfiles.findById(profileId);

    if (!imageProfile) {
      return {
        success: false,
        output: {
          success: false,
          error: 'Image profile not found or not authorized',
          code: 'PROFILE_NOT_FOUND',
          message: `Image profile "${profileId}" does not exist or you do not have access to it`,
        },
      };
    }

    // The key the profile sends: its stored key, or '' when its provider
    // needs none. A missing key and a gone or empty key row both fail here.
    const key = await resolveProfileApiKey(repos, imageProfile);
    if (!key.ok) {
      logger.debug('[Image Generation] Image profile has no usable API key', {
        profileId: imageProfile.id,
        reason: key.reason,
      });
      return {
        success: false,
        output: {
          success: false,
          error: key.reason === 'key-off' ? 'API key switched off' : 'No API key configured',
          code: 'NO_API_KEY',
          message: key.reason === 'key-off'
            ? describeKeyFailure(key)
            : `Image profile "${imageProfile.name}" does not have a valid API key configured`,
        },
      };
    }

    // Downstream reads only `apiKey.key_value`.
    return { success: true, profile: { ...imageProfile, apiKey: { key_value: key.apiKey } } };
  } catch (error) {
    throw new ImageGenerationError(
      'DATABASE_ERROR',
      'Failed to load image profile',
      toolFailureText(error, 'generate_image')
    );
  }
}

/**
 * What a provider call produced, and who produced it.
 */
interface ProviderGenerationResult {
  images: GeneratedImageResult[];
  /** How many more came back empty or could not be stored. */
  failed: number;
  /** The profile that actually answered — the understudy after a Concierge reroute. */
  answeringProfile: { provider: string; modelName: string; name: string; id: string };
  /** The Concierge's call sheet; empty when the first profile answered. */
  routeTrail: RouteAttempt[];
}

/**
 * Generate images using the provider
 *
 * The provider call runs through `generateImageWithConciergeFailover`: a
 * content-moderation refusal is retried once on an uncensored understudy
 * (when the Concierge policy allows failover), and whatever happened is returned as a route trail for
 * the TOOL message.
 */
interface ProviderGenerationOptions {
  toolInput: ImageGenerationToolInput;
  imageProfile: any;
  userId: string;
  conciergePolicy: ResolvedConciergePolicy;
  chatId?: string;
  primaryVia?: RouteAttemptVia;
  chat?: ConciergeChat | null;
  /**
   * How the pictures are filed for `chatId` (subject, tags, the Lantern's
   * notice), read before anything was written (`prepareChatFiling`); null
   * leaves them unfiled.
   */
  filing: ChatFiling | null;
  /**
   * The prompt for the profile the failover asks, when it may differ by
   * profile ("Use the scene": a concealed prompt re-crafted candidly for the
   * understudy). Without it every profile gets `toolInput.prompt`.
   */
  promptFor?: (profile: ImageProfile) => Promise<string>;
  /** Pass the profile's stored shape to `requestedOrientation` (the dialog's call). */
  honorProfileShape?: boolean;
  /** Told when the pictures have come back and are being stored. */
  onSaving?: () => void;
  /** Image profiles the understudy may not be (they already refused this picture). */
  excludeImageProfileIds?: readonly string[];
}

async function generateImagesWithProvider(options: ProviderGenerationOptions): Promise<ProviderGenerationResult & { sentPrompt: string }> {
  const {
    toolInput,
    imageProfile,
    userId,
    conciergePolicy,
    chatId,
    primaryVia = 'primary',
    chat,
    filing,
    promptFor,
    excludeImageProfileIds,
  } = options;
  // One call against one profile. Owns everything profile-specific: the
  // shared builder merges that profile's defaults under the tool's input,
  // resolves the orientation onto its own mechanism and appends its LoRA
  // trigger phrases; the LLM-log line names it. `toolInput.prompt` is already
  // the expanded prompt, so whatever the builder appends lands in final form.
  let sentPrompt = toolInput.prompt;
  const attemptWith = (prompt: string, profile: ImageProfile) => makeLoggedImageAttempt({
    userId,
    logType: 'IMAGE_GENERATION',
    prompt,
    primaryProfileId: imageProfile.id,
    chatId: chatId ?? null,
    params: {
      overrides: toolInputOverrides(toolInput),
      orientation: requestedOrientation(
        toolInput,
        // The shape the dialog showed is the asked-for profile's; an
        // understudy keeps its own.
        options.honorProfileShape && profile.id === imageProfile.id ? profile.parameters as Record<string, unknown> : null,
      ),
      logContext: { context: 'tools.generate_image', chatId },
    },
  });
  const attempt: ImageAttempt = async (profile, key) => {
    const prompt = promptFor ? await promptFor(profile) : toolInput.prompt;
    sentPrompt = prompt;
    return attemptWith(prompt, profile)(profile, key);
  };

  // Before a provider is paid for pictures that could not be kept.
  try {
    await guardLanternStore('generate_image');
  } catch (error) {
    logger.debug('[ImageGeneration] Nothing drawn: the pictures have nowhere to go', { chatId, error: getErrorMessage(error) });
    throw new ImageGenerationError('STORAGE_ERROR', `No image was made: ${toolFailureText(error, 'generate_image')}`);
  }

  let outcome;
  try {
    outcome = await generateImageWithConciergeFailover(
      { profile: imageProfile as ImageProfile, apiKey: imageProfile.apiKey.key_value as string },
      attempt,
      { userId, chatId, purpose: 'tool', conciergePolicy, chat, primaryVia, excludeProfileIds: excludeImageProfileIds },
    );
  } catch (error) {
    const errorMessage = toolErrorMessage(error);
    const trail = getConciergeTrail(error);
    logger.error('Image generation failed:', {
      errorMessage: getErrorMessage(error),
      conciergeTrail: trail?.map(a => ({ profileName: a.profileName, outcome: a.outcome })),
    }, error as Error);
    throw new ImageGenerationError(
      'PROVIDER_ERROR',
      trail && trail.length > 1
        ? `Image generation failed after Concierge reroute: ${errorMessage}`
        : `Image generation failed: ${errorMessage}`,
      error
    );
  }

  const generationResponse = outcome.result;
  const activeProfile = outcome.profile;
  if (outcome.rerouted) {
    logger.info('[Image Generation] Concierge uncensored reroute succeeded', {
      originalProfileId: imageProfile.id,
      fallbackProfileId: activeProfile.id,
      fallbackProvider: activeProfile.provider,
      fallbackModel: activeProfile.modelName,
    });
  }

  // Save images and create database records
  options.onSaving?.();
  try {
    const { stored: images, failed, reason } = await storeEachPicture(generationResponse.images, async (_img, index) => {
      const decoded = await decodeProviderImage(generationResponse, 'generated', index);
      if (!decoded) throw new NoPicturesError();
      // Not filed for the chat yet (the dialog's pictures): no subject, no
      // tags, no notice — keeping one files it (#593).
      return saveGeneratedImage(decoded, userId, filing, {
        prompt: sentPrompt,
        revisedPrompt: decoded.revisedPrompt ?? undefined,
        model: activeProfile.modelName,
        provider: activeProfile.provider,
        routeTrail: outcome.trail.length > 0 ? outcome.trail : undefined,
        moderation: outcome.moderation,
      });
    });
    if (images.length === 0) throw reason;
    return {
      images,
      failed,
      answeringProfile: {
        id: activeProfile.id,
        name: activeProfile.name,
        provider: activeProfile.provider,
        modelName: activeProfile.modelName,
      },
      routeTrail: outcome.trail,
      sentPrompt,
    };
  } catch (error) {
    logger.error('Failed to save images:', {}, error as Error);
    if (error instanceof ImageGenerationError) {
      throw error;
    }
    if (error instanceof NoPicturesError) {
      throw new ImageGenerationError('NO_PICTURES', error.message);
    }
    throw new ImageGenerationError(
      'STORAGE_ERROR',
      'Failed to save generated images',
      toolErrorMessage(error)
    );
  }
}

/**
 * Options for prompt expansion with style trigger phrases
 */
interface PromptExpansionOptions {
  /** Style trigger phrase to incorporate into the prompt */
  styleTriggerPhrase?: string;
  /** Name of the selected style (for context) */
  styleName?: string;
}

/** Placeholders that always name a person, never a thing. */
const PERSON_PLACEHOLDERS = new Set(['me', 'i', 'char', 'user']);

/**
 * The Atlas's part in an image prompt: `{{Name}}` placeholders that name an
 * Atlas term and no character rewritten to the entry's canonical name, and
 * the things the prompt names that have a graphic prompt. The view is the
 * chat's cast view, or General without a chat. Never throws — a failure is no
 * reference, the prompt is left as it was, and `unread` says that the prompt
 * may name a thing all the same.
 */
async function resolvePromptAtlas(
  prompt: string,
  chatId?: string,
): Promise<{ prompt: string; knownThings: KnownThing[]; unread: boolean }> {
  try {
    const repos = getRepositories();
    const chat = chatId
      ? await readGuidance('the notes on the things the prompt names', () => repos.chats.findById(chatId), { chatId })
      : null;
    const view = await loadImageAtlasView(repos, { chat, projectId: chat?.projectId ?? null, path: 'generate-image' });
    const unread = view.unread.length > 0;
    if (view.entries.length === 0) return { prompt, knownThings: [], unread };
    const workspace = await repos.characters.findAll();
    const people = workspace.map(c => ({ name: c.name, aliases: c.aliases ?? [] }));
    // A picture is the room's: every seat's outward names are people's too.
    const roomCast = chat ? await loadOutwardCast(chat, ROOM_VIEWER, { characters: workspace, charactersOnly: true }) : null;
    // Every term a person answers to — the workspace's names and aliases and
    // each seat's outward names (a disguise's name included) — so a
    // `{{Disguise}}` that shares a term with an Atlas entry stays a person.
    const personKeys = new Set<string>(
      personTerms(people, { cast: roomCast }).map(term => term.toLowerCase()),
    );
    logger.debug('[Image Generation] Person terms for Atlas placeholders', {
      chatId,
      personTerms: personKeys.size,
      seated: roomCast?.seated().length ?? 0,
    });
    const isCharacter = (name: string) => {
      const key = name.trim().toLowerCase();
      return PERSON_PLACEHOLDERS.has(key) || personKeys.has(key);
    };
    const rewritten = resolveAtlasPlaceholders(prompt, view, isCharacter);
    const knownThings = resolveAtlasImageReferences({ view, texts: [rewritten.prompt], people, cast: roomCast, path: 'generate-image' });
    if (rewritten.names.length > 0 || knownThings.length > 0) {
      logger.debug('[Image Generation] Atlas things named in the prompt', {
        chatId,
        placeholders: rewritten.names,
        things: knownThings.map(t => t.name),
      });
    }
    return { prompt: rewritten.names.length > 0 ? rewritten.prompt : prompt, knownThings, unread };
  } catch (error) {
    logger.warn('[Image Generation] Could not read the Atlas for the prompt; continuing without it', {
      chatId,
      error: getErrorMessage(error),
    });
    return { prompt, knownThings: [], unread: true };
  }
}

/**
 * Expand prompt with character/user character placeholders using cheap LLM
 */
async function expandPromptWithDescriptions(
  originalPrompt: string,
  userId: string,
  provider: string,
  chatId?: string,
  callingParticipantId?: string,
  cheapLLMSettings?: CheapLLMSettings,
  styleOptions?: PromptExpansionOptions,
  isDangerous?: boolean,
  resolvedAppearances?: ResolvedCharacterAppearance[],
  imagePromptProfileId?: string | null
): Promise<{ expandedPrompt: string; wasExpanded: boolean }> {
  try {
    // The Atlas: things the prompt names, with what each looks like. A
    // `{{Name}}` that names no character but an Atlas term becomes the
    // entry's canonical name. With no reference the call is exactly as it was.
    const atlas = await resolvePromptAtlas(originalPrompt, chatId);
    const workingPrompt = atlas.prompt;
    const knownThings = atlas.knownThings;

    // Parse and resolve placeholders
    const rawPlaceholders = parsePlaceholders(workingPrompt);
    // A prompt that names nothing goes out as typed. While the Atlas is unread
    // nobody knows whether it does, so it goes to the crafter, which has the
    // style notes a prompt that names a thing is owed.
    if (atlas.unread) {
      logger.debug('[Image Generation] The Atlas could not be read whole; the prompt goes to the crafter', { chatId });
    }
    if (rawPlaceholders.length === 0 && knownThings.length === 0 && !atlas.unread) {
      return {
        expandedPrompt: originalPrompt,
        wasExpanded: false,
      };
    }

    // A read that fails anywhere from here to the crafter ends the picture
    // (`readGuidance`): an unread figure would lose its guidelines, and a prompt
    // sent as typed would go out with none of the guidance.
    const resolvedPlaceholders = rawPlaceholders.length > 0
      ? await readGuidance(
          'the particulars of those pictured',
          () => resolvePlaceholders(rawPlaceholders, chatId, callingParticipantId),
          { chatId },
        )
      : [];

    // Build expansion context, injecting resolved appearances if available
    const expansionContext = buildExpansionContext(
      workingPrompt,
      resolvedPlaceholders,
      provider,
      resolvedAppearances
    );

    // Get cheap LLM selection
    const repos = getRepositories();
    const allProfiles = await readGuidance(
      'the particulars of the model that words the prompt',
      () => repos.connections.findAll(),
      { chatId },
    );

    // Use the Concierge desk's image prompt crafter only when the prompt was
    // flagged as dangerous (or the chat routes direct)
    let cheapLLMSelection: CheapLLMSelection | null = null;
    if (isDangerous && imagePromptProfileId) {
      const imagePromptProfile = allProfiles.find(p => p.id === imagePromptProfileId);
      if (imagePromptProfile) {
        // Create a direct selection from the uncensored override profile
        cheapLLMSelection = selectionFromProfile(imagePromptProfile, { localBaseUrlFallback: true });
        logger.info('[Image Generation] Using uncensored image prompt profile for dangerous content', {
          context: 'llm-api',
          profileId: imagePromptProfile.id,
          profileName: imagePromptProfile.name,
        });
      } else {
        logger.warn('[Image Generation] Uncensored image prompt profile not found, falling back to global cheap LLM', {
          context: 'llm-api',
          configuredProfileId: imagePromptProfileId,
        });
      }
    }

    // If no override selection, use the standard cheap LLM logic
    if (!cheapLLMSelection) {
      const resolved = selectCheapLLMFromProfiles(allProfiles, buildCheapLLMConfig({ cheapLLMSettings }));

      if (!resolved) {
        // No profiles available: the original prompt, with any Atlas things'
        // looks appended (no crafter will place them).
        return knownThings.length > 0
          ? { expandedPrompt: appendKnownThings(workingPrompt, knownThings), wasExpanded: true }
          : { expandedPrompt: originalPrompt, wasExpanded: false };
      }

      cheapLLMSelection = resolved.selection;
    }

    // Resolve default aesthetics (scene + figures, project-over-global) and the
    // Ariel Clause (per-character depiction guidelines) for the depicted
    // characters. Guidance that cannot be read ends the picture
    // (`ImageGuidanceUnreadableError`); it is never crafted without.
    const chat = chatId
      ? await readGuidance("the project's style notes", () => repos.chats.findById(chatId), { chatId })
      : null;
    const projectOfficialMountPointId = await getProjectOfficialMountPointId(chat?.projectId);
    const [sceneAesthetic, characterAesthetic] = await Promise.all([
      resolveAesthetic({ kind: 'lantern', projectOfficialMountPointId }),
      resolveAesthetic({ kind: 'aurora', projectOfficialMountPointId }),
    ]);
    let depictionGuidelines: Array<{ characterName: string; content: string }> = [];
    // One subject per real character, with the face the picture shows it
    // under; the vault is read only for a figure drawn as themself.
    const outwardByEntity = new Map<string, NonNullable<(typeof resolvedPlaceholders)[number]['outward']>>();
    for (const p of resolvedPlaceholders) {
      if (p.entityId && p.outward && !outwardByEntity.has(p.entityId)) outwardByEntity.set(p.entityId, p.outward);
    }
    const entityIds = Array.from(outwardByEntity.keys());
    if (entityIds.length > 0) {
      const depicted = (await readGuidance(
        'the depiction guidelines of those pictured',
        () => Promise.all(entityIds.map(id => repos.characters.findById(id))),
        { chatId, characterIds: entityIds },
      )).filter((c): c is NonNullable<typeof c> => Boolean(c));
      logger.debug('[Image Generation] Reading depiction guidelines for the depicted characters', {
        chatId,
        characterIds: depicted.map(c => c.id),
      });
      depictionGuidelines = await resolveDepictionGuidelines(
        depicted.map(character => ({ character, outward: outwardByEntity.get(character.id)! })),
      );
    }

    const craftResult = await craftImagePrompt(
      {
        originalPrompt: expansionContext.originalPrompt,
        placeholders: expansionContext.placeholders,
        targetLength: expansionContext.targetLength,
        provider: expansionContext.provider,
        styleTriggerPhrase: styleOptions?.styleTriggerPhrase,
        styleName: styleOptions?.styleName,
        sceneAesthetic,
        characterAesthetic,
        depictionGuidelines,
        ...(knownThings.length > 0 && { knownThings }),
      },
      cheapLLMSelection,
      userId,
      chatId
    );

    if (craftResult.success && craftResult.result) {
      return {
        expandedPrompt: craftResult.result,
        wasExpanded: true,
      };
    }

    // If crafting failed, fall back to simple substitution using the longest available description
    let fallbackPrompt = workingPrompt;
    for (const placeholder of expansionContext.placeholders) {
      const description =
        placeholder.tiers.complete ||
        placeholder.tiers.long ||
        placeholder.tiers.medium ||
        placeholder.tiers.short ||
        placeholder.name;

      fallbackPrompt = fallbackPrompt.replace(placeholder.placeholder, description);
    }
    // No crafter placed the Atlas things, so their looks ride at the end.
    if (knownThings.length > 0) {
      logger.debug('[Image Generation] Crafter unavailable; appending Atlas things to the substituted prompt', {
        chatId,
        things: knownThings.map(t => t.name),
      });
      fallbackPrompt = appendKnownThings(fallbackPrompt, knownThings);
    }

    return {
      expandedPrompt: fallbackPrompt,
      wasExpanded: true,
    };
  } catch (error) {
    if (isImageGuidanceUnreadableError(error)) throw error;
    logger.error('Prompt expansion failed:', {}, error as Error);
    // On error, return original prompt
    return {
      expandedPrompt: originalPrompt,
      wasExpanded: false,
    };
  }
}

/**
 * Validate input and load the image profile and provider
 */
async function validateAndLoadProfile(
  input: unknown,
  context: ImageToolExecutionContext
): Promise<{ toolInput: ImageGenerationToolInput; imageProfile: any } | ImageGenerationToolOutput> {
  // 1. Validate input
  const parsed = validateImageGenerationInput(input);
  if (!parsed) {
    return {
      success: false,
      error: 'Invalid input: prompt is required and must be a non-empty string',
      code: 'INVALID_INPUT',
      message: 'Image generation tool received invalid parameters',
    };
  }

  const toolInput = parsed;

  // 2. Load and validate profile
  const profileResult = await loadAndValidateProfile(context.profileId);
  if (!profileResult.success) {
    return profileResult.output as ImageGenerationToolOutput;
  }

  const imageProfile = profileResult.profile;

  // 3. Validate provider
  await ensurePluginsLoaded();
  try {
    createImageProvider(imageProfile.provider);
  } catch (e) {
    return {
      success: false,
      error: 'Unknown provider',
      code: 'UNKNOWN_PROVIDER',
      message: `Image provider "${imageProfile.provider}" is not supported`,
      provider: imageProfile.provider,
      model: imageProfile.modelName,
    };
  }

  return { toolInput, imageProfile };
}

/**
 * Classify content for dangerous material and reroute the image provider if needed
 */
async function classifyAndRouteForDangerousContent(
  toolInput: ImageGenerationToolInput,
  imageProfile: any,
  chatSettings: InstanceSettings | undefined,
  conciergePolicy: ResolvedConciergePolicy,
  cheapLLMSelection: CheapLLMSelection | null,
  context: ImageToolExecutionContext
): Promise<{
  imagePromptDangerous: boolean;
  effectiveImageProfile: any;
  styleOptions: PromptExpansionOptions | undefined;
}> {
  let imagePromptDangerous = false;
  let effectiveImageProfile = imageProfile;

  // 5. Get style trigger phrase if available
  let styleOptions: PromptExpansionOptions | undefined;
  const constraints = getImageProviderConstraints(imageProfile.provider);

  if (constraints?.styleInfo) {
    // Determine the selected style from tool input or profile defaults
    const selectedStyle =
      toolInput.style ||
      (imageProfile.parameters as Record<string, unknown>)?.style as string | undefined;

    if (selectedStyle && constraints.styleInfo[selectedStyle]) {
      const styleInfo = constraints.styleInfo[selectedStyle];
      if (styleInfo.triggerPhrase) {
        styleOptions = {
          styleTriggerPhrase: styleInfo.triggerPhrase,
          styleName: styleInfo.name,
        };
      }
    }
  }

  // 5a. An Unmoderated chat goes straight to the uncensored desk: the verdict
  // is already in, so there is no pre-screen to wait on (`routeDirect`).
  if (conciergePolicy.routeDirect) {
    imagePromptDangerous = true;
    try {
      const routeResult = await resolveImageProviderForDangerousContent(
        imageProfile,
        imageProfile.apiKey.key_value,
        conciergePolicy,
        context.userId
      );
      if (routeResult.rerouted) {
        effectiveImageProfile = { ...routeResult.imageProfile, apiKey: imageProfile.apiKey };
        const reroutedProfileResult = await loadAndValidateProfile(routeResult.imageProfile.id);
        if (reroutedProfileResult.success && reroutedProfileResult.profile) {
          effectiveImageProfile = reroutedProfileResult.profile;
        }
        logger.info('[Image Generation] Unmoderated chat routed direct to uncensored image provider', {
          chatId: context.chatId,
          originalProfile: imageProfile.name,
          uncensoredProfile: routeResult.imageProfile.name,
          reason: routeResult.reason,
        });
      } else {
        logger.debug('[Image Generation] Unmoderated chat has no uncensored image provider; using original', {
          chatId: context.chatId,
          reason: routeResult.reason,
        });
      }
    } catch (error) {
      // Fail safe — the post-hoc failover still stands behind the call
      logger.error('[Image Generation] Direct uncensored routing failed, continuing on the original profile', {
        chatId: context.chatId,
        error: getErrorMessage(error),
      });
    }
  }

  // 5b. Classify user's image prompt before expansion (scanImagePrompts)
  if (conciergePolicy.preScreen.enabled && conciergePolicy.preScreen.scanImagePrompts && cheapLLMSelection) {
    try {
      const promptClassification = await classifyDangerousContent(
        toolInput.prompt,
        cheapLLMSelection,
        context.userId,
        conciergePolicy,
        context.chatId
      );

      if (promptClassification.verdict === 'unknown') {
        logger.warn('[Image Generation] The image prompt could not be classified; it goes on as unflagged', {
          chatId: context.chatId,
          why: promptClassification.why,
        });
      } else if (promptClassification.verdict === 'flagged') {
        imagePromptDangerous = true;
        logger.info('[Image Generation] User image prompt classified as dangerous', {
          chatId: context.chatId,
          score: promptClassification.score,
          categories: promptClassification.categories.map(c => c.category),
          conciergeSource: conciergePolicy.source,
        });

        // Where failover is allowed, reroute the image provider
        if (conciergePolicy.failoverAllowed) {
          const routeResult = await resolveImageProviderForDangerousContent(
            imageProfile,
            imageProfile.apiKey.key_value,
            conciergePolicy,
            context.userId
          );

          if (routeResult.rerouted) {
            effectiveImageProfile = { ...routeResult.imageProfile, apiKey: imageProfile.apiKey };
            // Reload the full profile with API key for the rerouted provider
            const reroutedProfileResult = await loadAndValidateProfile(routeResult.imageProfile.id);
            if (reroutedProfileResult.success && reroutedProfileResult.profile) {
              effectiveImageProfile = reroutedProfileResult.profile;
            }
            logger.info('[Image Generation] Rerouted to uncensored image provider', {
              chatId: context.chatId,
              originalProfile: imageProfile.name,
              uncensoredProfile: routeResult.imageProfile.name,
              reason: routeResult.reason,
            });
          } else {
            logger.warn('[Image Generation] No uncensored image provider available, using original', {
              chatId: context.chatId,
              reason: routeResult.reason,
            });
          }
        }
      }
    } catch (error) {
      // Fail safe - never block on classification errors
      logger.error('[Image Generation] Image prompt classification failed, continuing normally', {
        chatId: context.chatId,
        error: getErrorMessage(error),
      });
    }
  }

  // 5c. Fold in the trigger phrases of the effective profile's LoRAs, so the
  // prompt crafter weaves each adapter's magic word into the prompt it writes
  // rather than having it bolted on afterwards. Resolved against the profile
  // that will actually generate — the reroute above may have swapped it. The
  // params builder appends anything the crafter fails to say, so a skipped or
  // fallen-back expansion still delivers the phrase.
  const { triggerPhrase: loraTriggerPhrase } = resolveProfileLoras(effectiveImageProfile, {
    context: 'tools.generate_image.style-options',
    chatId: context.chatId,
  });
  if (loraTriggerPhrase) {
    const combined = styleOptions?.styleTriggerPhrase
      ? `${styleOptions.styleTriggerPhrase}, ${loraTriggerPhrase}`
      : loraTriggerPhrase;
    styleOptions = { ...styleOptions, styleTriggerPhrase: combined };
    logger.debug('[Image Generation] LoRA trigger phrases routed into prompt expansion', {
      chatId: context.chatId,
      profileId: effectiveImageProfile.id,
      loraTriggerPhrase,
    });
  }

  return { imagePromptDangerous, effectiveImageProfile, styleOptions };
}

/**
 * Resolve character appearances including wardrobe and sanitization
 */
async function resolveAppearances(
  toolInput: ImageGenerationToolInput,
  chatSettings: InstanceSettings | undefined,
  conciergePolicy: ResolvedConciergePolicy,
  cheapLLMSelection: CheapLLMSelection | null,
  effectiveImageProfile: ImageProfile,
  context: ImageToolExecutionContext
): Promise<{
  recentChatMessages: ChatMessage[];
  isDangerousChat: boolean;
  resolvedAppearances: ResolvedCharacterAppearance[] | undefined;
}> {
  const repos = getRepositories();

  // 5c. Fetch recent chat messages for appearance resolution (if chatId)
  let recentChatMessages: ChatMessage[] = [];
  let isDangerousChat = false;
  if (context.chatId) {
    try {
      const chat = await repos.chats.findById(context.chatId);
      isDangerousChat = shouldUseUncensoredRoute(chat);

      const chatEvents = await repos.chats.getMessages(context.chatId);
      // The picture posts to the room, so it reads what the room heard: no
      // whispers, Staff notes to one seat, inform records or tool output.
      // Each line keeps its seat and time, so it is named by the name in
      // force when it was spoken.
      recentChatMessages = extractRoomConversation(chatEvents).slice(-20);
      logger.debug('[Image Generation] Room conversation read for appearance resolution', {
        chatId: context.chatId,
        events: chatEvents.length,
        lines: recentChatMessages.length,
      });

    } catch (error) {
      logger.warn('[Image Generation] Failed to fetch chat messages, skipping appearance resolution', {
        chatId: context.chatId,
        errorMessage: getErrorMessage(error),
      });
    }
  }

  // 5d. Resolve character appearances (context-aware)
  let resolvedAppearances: ResolvedCharacterAppearance[] | undefined;
  if (parsePlaceholders(toolInput.prompt).length > 0) {
    try {
      // Build a cheap LLM selection for appearance resolution
      let appearanceLLMSelection = cheapLLMSelection;
      if (!appearanceLLMSelection) {
        const resolved = await resolveCheapLLMSelectionForUser(repos, chatSettings);
        appearanceLLMSelection = resolved?.selection ?? null;
      }

      // For dangerous chats, use uncensored provider for appearance resolution
      if (isDangerousChat && appearanceLLMSelection) {
        const profilesForUncensored = await repos.connections.findAll();
        appearanceLLMSelection = resolveUncensoredCheapLLMSelection(
          appearanceLLMSelection,
          true,
          conciergePolicy,
          profilesForUncensored
        );
      }

      if (appearanceLLMSelection) {
        // Resolve placeholders to get character data
        const rawPlaceholders = parsePlaceholders(toolInput.prompt);
        const resolvedPlaceholders = await resolvePlaceholders(
          rawPlaceholders,
          context.chatId,
          context.callingParticipantId
        );

        // Build appearance inputs from resolved placeholders, enriched with
        // equipped wardrobe items. Equipped slots are arrays-per-slot and may
        // contain composite items; resolveEquippedOutfitForCharacter expands
        // composites and returns per-slot leaf items.
        const repos = getRepositories();
        const projectTier = await resolveProjectMountPointIdsForChat(context.chatId);
        const appearanceInputs: AppearanceResolutionInput[] = [];
        for (const p of resolvedPlaceholders.filter(p => p.entityId && p.descriptions?.length)) {
          let equippedWardrobeItems: Array<{ slot: string; title: string; description?: string | null; imagePrompt?: string | null }> | undefined;
          if (context.chatId && p.entityId) {
            try {
              equippedWardrobeItems = await equippedWardrobeItemsForAppearance(
                repos,
                context.chatId,
                p.entityId,
                projectTier,
              );
            } catch (err) {
              logger.warn('[Image Generation] Failed to load equipped wardrobe items for character', {
                characterId: p.entityId,
                chatId: context.chatId,
                error: getErrorMessage(err),
              });
            }
          }
          appearanceInputs.push({
            characterId: p.entityId!,
            characterName: p.name,
            physicalDescription: (p.descriptions && p.descriptions[0]) || null,
            equippedWardrobeItems,
          });
        }

        if (appearanceInputs.length > 0) {
          const resolutionResult = await resolveCharacterAppearances(
            appearanceInputs,
            recentChatMessages,
            toolInput.prompt,
            appearanceLLMSelection,
            context.userId,
            context.chatId
          );
          resolvedAppearances = resolutionResult.appearances;

          // Ask about the profile this image will actually be painted on —
          // the chat's own, or the one steps 5a/5b rerouted to — never about
          // whether an uncensored profile exists somewhere (bug 133).
          const imageTargetUncensored = isUncensoredImageProfile(effectiveImageProfile, conciergePolicy);

          // Sanitize appearances through the Concierge
          resolvedAppearances = await sanitizeAppearancesIfNeeded(
            resolvedAppearances,
            conciergePolicy,
            imageTargetUncensored,
            appearanceLLMSelection,
            context.userId,
            context.chatId
          );

        }
      }
    } catch (error) {
      // Fail safe — fall back to current behavior
      logger.warn('[Image Generation] Appearance resolution failed, using raw descriptions', {
        chatId: context.chatId,
        errorMessage: getErrorMessage(error),
      });
      resolvedAppearances = undefined;
    }
  }

  return { recentChatMessages, isDangerousChat, resolvedAppearances };
}

/**
 * Expand the prompt with context and classify expanded content for dangerous material
 */
async function expandPromptWithContext(
  toolInput: ImageGenerationToolInput,
  imageProfile: any,
  effectiveImageProfile: any,
  chatSettings: InstanceSettings | undefined,
  conciergePolicy: ResolvedConciergePolicy,
  cheapLLMSelection: CheapLLMSelection | null,
  imagePromptDangerous: boolean,
  styleOptions: PromptExpansionOptions | undefined,
  resolvedAppearances: ResolvedCharacterAppearance[] | undefined,
  context: ImageToolExecutionContext
): Promise<{
  expandedPrompt: string;
  effectiveImageProfile: any;
}> {
  // 6. Expand prompt with character/user character descriptions if needed
  let expandedPrompt = toolInput.prompt;
  try {
    const expandResult = await expandPromptWithDescriptions(
      toolInput.prompt,
      context.userId,
      effectiveImageProfile.provider,
      context.chatId,
      context.callingParticipantId,
      chatSettings?.cheapLLMSettings,
      styleOptions,
      imagePromptDangerous,
      resolvedAppearances,
      conciergePolicy.desk.imagePromptProfileId
    );
    expandedPrompt = expandResult.expandedPrompt;
  } catch (error) {
    // The guidance is not optional: no picture goes out without it.
    if (isImageGuidanceUnreadableError(error)) throw error;
    // If expansion fails, just use the original prompt
    logger.warn('Prompt expansion failed, using original prompt:', { errorMessage: getErrorMessage(error) });
    expandedPrompt = toolInput.prompt;
  }

  // 6b. Classify expanded prompt before image generation (scanImageGeneration)
  if (conciergePolicy.preScreen.enabled && conciergePolicy.preScreen.scanImageGeneration && cheapLLMSelection && expandedPrompt !== toolInput.prompt) {
    try {
      const expandedClassification = await classifyDangerousContent(
        expandedPrompt,
        cheapLLMSelection,
        context.userId,
        conciergePolicy,
        context.chatId
      );

      if (expandedClassification.verdict === 'unknown') {
        logger.warn('[Image Generation] The expanded prompt could not be classified; it goes on as unflagged', {
          chatId: context.chatId,
          why: expandedClassification.why,
        });
      } else if (expandedClassification.verdict === 'flagged' && !imagePromptDangerous) {
        // The expanded prompt is dangerous but original wasn't - still try to reroute
        logger.info('[Image Generation] Expanded prompt classified as dangerous', {
          chatId: context.chatId,
          score: expandedClassification.score,
          categories: expandedClassification.categories.map(c => c.category),
          conciergeSource: conciergePolicy.source,
        });

        if (conciergePolicy.failoverAllowed && effectiveImageProfile === imageProfile) {
          const routeResult = await resolveImageProviderForDangerousContent(
            imageProfile,
            imageProfile.apiKey.key_value,
            conciergePolicy,
            context.userId
          );

          if (routeResult.rerouted) {
            const reroutedProfileResult = await loadAndValidateProfile(routeResult.imageProfile.id);
            if (reroutedProfileResult.success && reroutedProfileResult.profile) {
              effectiveImageProfile = reroutedProfileResult.profile;
            }
            logger.info('[Image Generation] Rerouted to uncensored image provider (expanded prompt)', {
              chatId: context.chatId,
              originalProfile: imageProfile.name,
              uncensoredProfile: routeResult.imageProfile.name,
            });
          }
        }
      }
    } catch (error) {
      // Fail safe
      logger.error('[Image Generation] Expanded prompt classification failed, continuing normally', {
        chatId: context.chatId,
        error: getErrorMessage(error),
      });
    }
  }

  return { expandedPrompt, effectiveImageProfile };
}

/**
 * Load chat settings and build the cheap LLM selection for dangerous content classification
 */
async function loadSettingsAndBuildCheapLLM(
  chatSettings: InstanceSettings | undefined,
  chat?: ConciergeChat | null
): Promise<{
  conciergePolicy: ResolvedConciergePolicy;
  cheapLLMSelection: CheapLLMSelection | null;
}> {
  // 4b. Resolve the Concierge policy (the chat's Concierge state applies)
  const conciergePolicy = resolveConciergeSettings(chatSettings ?? null, chat);
  logger.debug('[Image Generation] Concierge policy resolved', {
    conciergeSource: conciergePolicy.source,
    conciergeState: conciergePolicy.state,
    preScreen: conciergePolicy.preScreen.enabled,
    failoverAllowed: conciergePolicy.failoverAllowed,
    routeDirect: conciergePolicy.routeDirect,
  });

  // 4c. Build cheap LLM selection for the pre-screen classifier
  let cheapLLMSelection: CheapLLMSelection | null = null;
  if (
    conciergePolicy.preScreen.enabled &&
    (conciergePolicy.preScreen.scanImagePrompts || conciergePolicy.preScreen.scanImageGeneration)
  ) {
    try {
      const resolved = await resolveCheapLLMSelectionForUser(getRepositories(), chatSettings);
      cheapLLMSelection = resolved?.selection ?? null;
    } catch (error) {
      logger.warn('[Image Generation] Failed to build cheap LLM selection for danger classification', {
        errorMessage: getErrorMessage(error),
      });
    }
  }

  return { conciergePolicy, cheapLLMSelection };
}

/**
 * Execute the image generation tool
 *
 * Runs inline in the turn rather than as a queued job, so it registers itself
 * with the activity registry: the "Img" chip is lit from the first token of
 * prompt crafting, through the Concierge check and the provider wait, until
 * the image has landed (or failed).
 *
 * Every answer carries how long it took, and a failure carries its record
 * (#595): the stage it failed at, its kind in plain words, the provider's own
 * message and how many profiles were tried.
 */
export async function executeImageGenerationTool(
  input: unknown,
  context: ImageToolExecutionContext
): Promise<ImageGenerationToolOutput> {
  return trackActivity('image', () => runTrackedImageGeneration(input, context));
}

/** Where a generation is, and since when it has been running. */
interface StageTracker {
  readonly startedAt: number;
  readonly stage: ImageGenerationStage;
  enter(stage: ImageGenerationStage): void;
}

/** The failure kind that a code names by itself, whatever was thrown. */
const FAILURE_KINDS_BY_CODE: Readonly<Record<string, ImageFailureKind>> = {
  INVALID_INPUT: 'invalid-request',
  NO_SCENE: 'invalid-request',
  PROFILE_NOT_FOUND: 'profile-unavailable',
  UNKNOWN_PROVIDER: 'profile-unavailable',
  NO_API_KEY: 'no-key',
  NO_PROMPT: 'no-prompt',
  NO_PICTURES: 'provider-error',
  STORAGE_ERROR: 'storage',
};

async function runTrackedImageGeneration(
  input: unknown,
  context: ImageToolExecutionContext
): Promise<ImageGenerationToolOutput> {
  let current: ImageGenerationStage = 'preparing';
  const tracker: StageTracker = {
    startedAt: Date.now(),
    get stage() { return current; },
    enter(stage) {
      current = stage;
      logger.debug('[Image Generation] Stage', { chatId: context.chatId, profileId: context.profileId, stage });
      try {
        context.onStage?.(stage);
      } catch (error) {
        // A listener that throws costs a log line, never the picture.
        logger.warn('[Image Generation] Stage listener threw', { stage, error: getErrorMessage(error) });
      }
    },
  };
  tracker.enter('preparing');

  const output = await runImageGenerationTool(input, context, tracker);
  const durationMs = Date.now() - tracker.startedAt;
  if (output.success || output.failure) {
    return { ...output, durationMs };
  }
  return {
    ...output,
    durationMs,
    failure: describeImageFailure({
      stage: tracker.stage,
      startedAt: tracker.startedAt,
      kind: (output.code && FAILURE_KINDS_BY_CODE[output.code]) || 'unknown',
      detail: output.message,
      trail: output.routeTrail,
    }),
  };
}

/** A success's sentence, with the pictures that were lost when some were. */
function successMessage(sentence: string, failed: number): string {
  return failed > 0 ? `${sentence}. ${lostPicturesNote(failed)}` : sentence;
}

/** The sentence for a scene picture that never got a prompt. */
const SCENE_SKIP_MESSAGES: Readonly<Record<string, string>> = {
  'no-crafter': 'No connection profile is available to craft the prompt from the scene.',
  'craft-failed': 'The prompt crafter failed while writing the prompt from the scene.',
  'craft-declined': 'The prompt crafter declined to write a prompt for this scene.',
  'retry-abandoned': 'No uncensored understudy was available.',
};

/**
 * "Use the scene" (#594): the typed prompt is the brief, and the picture is
 * built from the chat's present scene by the story background's own builder
 * (`prepareScenePicture`), under the same Concierge rules. `{{placeholders}}`
 * in the brief pin a figure: the character is depicted (present or not) and
 * named to the crafter as one who must appear.
 */
async function runScenePictureGeneration(
  toolInput: ImageGenerationToolInput,
  imageProfile: any,
  context: ImageToolExecutionContext,
  tracker: StageTracker,
): Promise<ImageGenerationToolOutput> {
  const provider = imageProfile.provider as string;
  const model = imageProfile.modelName as string;
  if (!context.chatId) {
    return {
      success: false,
      error: 'No chat to read the scene from',
      code: 'NO_SCENE',
      message: '"Use the scene" works only inside a chat.',
      provider,
      model,
    };
  }
  const repos = getRepositories();
  const chat = await repos.chats.findById(context.chatId);
  if (!chat) {
    return {
      success: false,
      error: 'Chat not found',
      code: 'NO_SCENE',
      message: 'The chat whose scene was asked for could not be found.',
      provider,
      model,
    };
  }

  // Read before the scene's crafting and the picture write anything (#697).
  const filing = await prepareChatFiling(
    chat,
    context.chatId,
    context.userRequested ? undefined : context.callingParticipantId,
    context.fileForChat !== false,
  );

  tracker.enter('reading-scene');

  // The brief's placeholders: an Atlas `{{Thing}}` becomes the entry's name
  // (its look reaches the crafter through the scene's known things); a
  // person's pins that figure, named as the room knows them.
  const atlas = await resolvePromptAtlas(toolInput.prompt, context.chatId);
  let brief = atlas.prompt;
  const rawPlaceholders = parsePlaceholders(brief);
  const resolved = rawPlaceholders.length > 0
    ? await readGuidance(
        'the particulars of those pictured',
        () => resolvePlaceholders(rawPlaceholders, context.chatId, context.callingParticipantId),
        { chatId: context.chatId },
      )
    : [];
  const pinnedIds: string[] = [];
  const briefFigures: string[] = [];
  for (const placeholder of resolved) {
    const name = placeholder.outward?.name ?? placeholder.name;
    brief = brief.split(placeholder.placeholder).join(name);
    if (placeholder.entityId && !pinnedIds.includes(placeholder.entityId)) {
      pinnedIds.push(placeholder.entityId);
      briefFigures.push(name);
    }
  }
  // Who is in the room: present seats ('silent' counts), as a backdrop paints
  // them, and anyone the brief pins.
  const presentIds = chat.participants
    .filter(p => isParticipantPresent(p.status) && p.characterId)
    .map(p => p.characterId!);
  const characterIds = Array.from(new Set([...presentIds, ...pinnedIds]));
  logger.debug('[Image Generation] Scene picture: the brief and its cast', {
    chatId: context.chatId,
    presentCount: presentIds.length,
    pinned: briefFigures,
    briefLength: brief.length,
  });

  const prepared = await prepareScenePicture({
    chat,
    imageProfile: imageProfile as ImageProfile,
    imageApiKey: imageProfile.apiKey.key_value as string,
    characterIds,
    sceneContext: chat.title,
    brief,
    briefFigures,
    onCrafting: () => tracker.enter('crafting'),
    logContext: { context: 'tools.generate_image.scene', chatId: context.chatId },
  });
  if (!prepared.ok) {
    logger.info('[Image Generation] Scene picture got no prompt', {
      chatId: context.chatId,
      reason: prepared.reason,
      error: prepared.error,
    });
    return {
      success: false,
      error: 'No prompt',
      code: 'NO_PROMPT',
      message: SCENE_SKIP_MESSAGES[prepared.reason] ?? 'No prompt could be crafted from the scene.',
      provider,
      model,
    };
  }
  const plan = prepared.plan;

  // The painter the plan chose: the profile asked for (with the dialog's
  // options), or the uncensored desk an Unmoderated chat routes to.
  const primary = plan.primaryImageProfile.id === imageProfile.id
    ? imageProfile
    : { ...plan.primaryImageProfile, apiKey: { key_value: plan.primaryImageKey } };

  tracker.enter('painting');
  const { images, failed, answeringProfile, routeTrail, sentPrompt } = await generateImagesWithProvider({
    toolInput,
    imageProfile: primary,
    userId: context.userId,
    conciergePolicy: plan.conciergePolicy,
    chatId: context.chatId,
    primaryVia: context.primaryVia ?? (primary.id !== imageProfile.id ? 'concierge' : 'primary'),
    chat,
    filing,
    promptFor: plan.promptFor,
    honorProfileShape: context.userRequested === true,
    onSaving: () => tracker.enter('saving'),
    excludeImageProfileIds: context.excludeImageProfileIds,
  });

  return {
    success: true,
    images,
    failed,
    message: successMessage(`Successfully generated ${images.length} image(s) from the scene using ${answeringProfile.modelName}`, failed),
    provider: answeringProfile.provider,
    model: answeringProfile.modelName,
    profileName: answeringProfile.name,
    expandedPrompt: sentPrompt,
    ...(routeTrail.length > 0 ? { routeTrail } : {}),
  };
}

async function runImageGenerationTool(
  input: unknown,
  context: ImageToolExecutionContext,
  tracker: StageTracker,
): Promise<ImageGenerationToolOutput> {
  let imageProfile: any = null;

  try {
    // 1-3. Validate input, load profile, validate provider
    const validationResult = await validateAndLoadProfile(input, context);
    if ('success' in validationResult && !('toolInput' in validationResult)) {
      return validationResult as ImageGenerationToolOutput;
    }
    const { toolInput, imageProfile: loadedProfile } = validationResult as { toolInput: ImageGenerationToolInput; imageProfile: any };
    imageProfile = loadedProfile;

    // 3b. The dialog's options for this picture, over the profile's stored
    // ones (#592). Only this profile: a Concierge reroute loads its own.
    if (context.parameterOverrides && Object.keys(context.parameterOverrides).length > 0) {
      imageProfile = {
        ...loadedProfile,
        parameters: applyParameterOverrides(loadedProfile.parameters, context.parameterOverrides),
      };
      logger.debug('[Image Generation] Per-generation options laid over the profile', {
        profileId: loadedProfile.id,
        keys: Object.keys(context.parameterOverrides),
      });
    }

    // "Use the scene": the story background's builder, with the prompt as the brief.
    if (context.useScene) {
      return await runScenePictureGeneration(toolInput, imageProfile, context, tracker);
    }

    // 4. The settings: the Concierge's say who may paint this, and the
    // background model's who words and checks the prompt, so no picture is
    // made on a default in place of either. In a turn that fails the tool
    // call, and the turn goes on.
    const repos = getRepositories();
    const chatSettings = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES });

    // Fetch chat once so its Concierge state is honored everywhere downstream.
    // One that cannot be read is not taken for a Moderated chat: it may be Locked.
    const chatForOverride: ChatMetadata | null = context.chatId ? await repos.chats.findById(context.chatId) : null;

    // How the pictures are filed for the chat (tags, the notice's credit and
    // whether it is posted), read before anything this call writes (#697).
    // Whom the notice credits: the calling character's seat, or nobody (the
    // storyteller) when the user asked directly (#591).
    const filing = await prepareChatFiling(
      chatForOverride,
      context.chatId,
      context.userRequested ? undefined : context.callingParticipantId,
      context.fileForChat !== false,
    );

    // 4b-4c. Resolve the Concierge policy and build cheap LLM selection
    const { conciergePolicy, cheapLLMSelection } = await loadSettingsAndBuildCheapLLM(
      chatSettings,
      chatForOverride
    );

    // 5-5b. Classify content, resolve style options, and reroute if needed
    const {
      imagePromptDangerous,
      effectiveImageProfile: profileAfterClassification,
      styleOptions,
    } = await classifyAndRouteForDangerousContent(
      toolInput,
      imageProfile,
      chatSettings,
      conciergePolicy,
      cheapLLMSelection,
      context
    );

    // 5c-5d. Resolve character appearances
    if (parsePlaceholders(toolInput.prompt).length > 0) {
      tracker.enter('expanding');
    }
    const {
      resolvedAppearances,
    } = await resolveAppearances(
      toolInput,
      chatSettings,
      conciergePolicy,
      cheapLLMSelection,
      profileAfterClassification,
      context
    );

    // 6-6b. Expand prompt and classify expanded content
    tracker.enter('crafting');
    const {
      expandedPrompt,
      effectiveImageProfile: finalProfile,
    } = await expandPromptWithContext(
      toolInput,
      imageProfile,
      profileAfterClassification,
      chatSettings,
      conciergePolicy,
      cheapLLMSelection,
      imagePromptDangerous,
      styleOptions,
      resolvedAppearances,
      context
    );

    // Update the tool input with the expanded prompt
    const finalInput = {
      ...toolInput,
      prompt: expandedPrompt,
    };

    // 7. Generate images (using effective profile which may have been rerouted)
    // A pre-flight classifier reroute already swapped the profile: the trail
    // says the Concierge sent it, not that it was first on the call sheet.
    tracker.enter('painting');
    const { images: savedImages, failed, answeringProfile, routeTrail } = await generateImagesWithProvider({
      toolInput: finalInput,
      imageProfile: finalProfile,
      userId: context.userId,
      conciergePolicy,
      chatId: context.chatId,
      primaryVia: context.primaryVia ?? (finalProfile.id !== imageProfile.id ? 'concierge' : 'primary'),
      chat: chatForOverride,
      filing,
      honorProfileShape: context.userRequested === true,
      onSaving: () => tracker.enter('saving'),
      excludeImageProfileIds: context.excludeImageProfileIds,
    });

    // 8. Return success response. Names the profile that actually answered —
    // after a post-hoc Concierge reroute that is the understudy, not the
    // profile the model's call was addressed to.
    return {
      success: true,
      images: savedImages,
      failed,
      message: successMessage(`Successfully generated ${savedImages.length} image(s) using ${answeringProfile.modelName}`, failed),
      provider: answeringProfile.provider,
      model: answeringProfile.modelName,
      profileName: answeringProfile.name,
      expandedPrompt: expandedPrompt,
      ...(routeTrail.length > 0 ? { routeTrail } : {}),
    };
  } catch (error) {
    logger.error('Image generation tool error:', {}, error as Error);

    // Include provider and model in error response if profile was loaded
    const errorResponse: ImageGenerationToolOutput = {
      success: false,
      error: 'UNKNOWN_ERROR',
      code: 'UNKNOWN_ERROR',
      message: `An unexpected error occurred`,
    };

    // A refusal the Concierge could not get past still leaves its call sheet.
    const failedTrail = getConciergeTrail(
      error instanceof ImageGenerationError ? error.details : error
    );
    if (failedTrail) {
      errorResponse.routeTrail = failedTrail;
    }

    if (imageProfile) {
      errorResponse.provider = imageProfile.provider;
      errorResponse.model = imageProfile.modelName;
      errorResponse.profileName = imageProfile.name;
    }

    // The record of how it ended (#595): the stage, the kind (the Concierge's
    // verdict for a refusal, else the error's shape), the provider's words.
    errorResponse.failure = describeImageFailure({
      stage: tracker.stage,
      startedAt: tracker.startedAt,
      error,
      trail: failedTrail,
      ...(error instanceof ImageGenerationError && (error.code === 'STORAGE_ERROR' || error.code === 'NO_PICTURES')
        ? { kind: FAILURE_KINDS_BY_CODE[error.code] }
        : {}),
      // Its own sentence; the cause's words are the database's, for the log.
      ...(isImageGuidanceUnreadableError(error) ? { detail: error.message } : {}),
    });

    if (isImageGuidanceUnreadableError(error)) {
      errorResponse.error = 'GUIDANCE_UNREADABLE';
      errorResponse.code = 'GUIDANCE_UNREADABLE';
      errorResponse.message = error.message;
      return errorResponse;
    }

    if (error instanceof ImageGenerationError) {
      errorResponse.error = error.code;
      errorResponse.code = error.code;
      errorResponse.message = error.message;
      return errorResponse;
    }

    // Unexpected error
    const errorMessage = toolErrorMessage(error);
    errorResponse.message = `An unexpected error occurred: ${errorMessage}`;
    return errorResponse;
  }
}

/**
 * Get default image profile for user
 */
export async function getDefaultImageProfile() {
  try {
    const repos = getRepositories();
    const profile = await repos.imageProfiles.findDefault();

    if (!profile) {
      return null;
    }

    // Enrich with API key info (verify ownership)
    let apiKey = null;
    if (profile.apiKeyId) {
      const key = await repos.connections.findApiKeyById(profile.apiKeyId);
      if (key) {
        apiKey = {
          id: key.id,
          provider: key.provider,
          label: key.label,
        };
      }
    }

    return { ...profile, apiKey };
  } catch {
    // Database error - return null for missing profile
    return null;
  }
}
