/**
 * Apply Outfit Selections — Shared Helper
 *
 * Shared between the new-chat creation flow (`/api/v1/chats`) and the
 * add-participant flow (`/api/v1/chats/[id]?action=add-participant`).
 *
 * Resolves each character's `OutfitSelection` to a concrete `EquippedSlots`
 * record and persists it on the chat via the wear ledger's chokepoint,
 * `repos.wardrobeWear.commitEquippedOutfit`, along with the bundles each mode
 * dissolved — so an outfit put on at chat start is credited as worn.
 *
 * Modes:
 * - `default`       — load wardrobe items marked default and equip them
 * - `manual`        — use the slot assignments provided on the selection
 * - `none`          — empty every slot (character starts undressed)
 * - `previous_chat` — copy from `context.sourceChatId` (continuation flow);
 *                     falls back to defaults when nothing is available
 * - `llm_choose`    — ask a cheap LLM to pick an outfit; falls back to defaults
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import {
  dissolveCompositeToLeaves,
  dissolveCompositesInSlots,
  dropOverlappingEnsembles,
  spreadAcrossCoveredSlots,
} from '@/lib/wardrobe/slot-ops';
import type { EquipSource } from '@/lib/database/repositories/wardrobe-wear.repository';
import {
  CLOTHING_SLOT_TYPES,
  WARDROBE_SLOT_TYPES,
  allEquippedItemIds,
  isComposite,
  makeEmptyEquippedSlots,
} from '@/lib/schemas/wardrobe.types';
import type {
  EquippedSlots,
  OutfitSelection,
  WardrobeItem,
  WardrobeItemType,
} from '@/lib/schemas/wardrobe.types';
import {
  buildCheapLLMConfig,
  DEFAULT_CHEAP_LLM_CONFIG,
  type CheapLLMConfig,
} from '@/lib/llm/cheap-llm';
import {
  GREEN_ROOM_LLM_TIMEOUT_MS,
  GREEN_ROOM_TIMED_OUT,
  resolveGreenRoomSubprompts,
  selectGreenRoomLLM,
  withGreenRoomTimeout,
} from '@/lib/chat/opening/green-room/model';
import { chooseLLMOutfit } from '@/lib/memory/cheap-llm-tasks/outfit-selection';
import { resolveWardrobeInstructions } from '@/lib/wardrobe/wardrobe-instructions';
import { resolveEquippedOutfitForCharacter } from '@/lib/wardrobe/resolve-equipped';
import { createSharedTierLoader, loadWearablePool, type WearablePool } from '@/lib/wardrobe/pool';
import { noMounts, type TierMounts } from '@/lib/mount-index/unread-tier';
import { buildDefaultOutfitWithCredit } from '@/lib/wardrobe/default-outfit';
import { filterByPronounGuidance } from '@/lib/wardrobe/pronoun-guidance';
import { loadRecentOpenings } from '@/lib/wardrobe/recent-openings';
import type { GreenRoomNarrator, OutfitPreviewSlots } from '@/lib/chat/opening/narrator';

type Repos = RepositoryContainer;

/**
 * Context needed for LLM-based outfit selection during chat creation or
 * participant addition.
 */
export interface OutfitSelectionContext {
  userId: string;
  /**
   * Project document stores in scope for this chat, resolved by the caller from
   * the project id it already holds (`resolveProjectMountPointIds` /
   * `resolveProjectMountPointIdsForChat`). Folded into the shared wardrobe tier
   * alongside Quilltap General.
   *
   * Required rather than optional so a future call site that forgets it fails
   * to compile instead of silently dressing characters from one tier.
   */
  projectTier: TierMounts;
  scenarioText?: string | null;
  cheapLLMConfig?: CheapLLMConfig;
  /**
   * When the new chat is a continuation of an existing one, the source chat
   * ID flows through here so the `'previous_chat'` mode can copy each
   * character's equipped outfit forward. Falls back to default outfit when
   * the source chat has nothing equipped for a given character (e.g. a
   * newly-joined participant).
   */
  sourceChatId?: string | null;
  /**
   * The Green Room's narrator (`lib/chat/opening/narrator.ts`). Only the
   * `llm_choose` mode narrates (it's the slow, LLM-backed path): it announces
   * "consulting the wardrobe for <name>" before the call and publishes the
   * decided outfit afterwards. Silent when absent.
   */
  narrator?: GreenRoomNarrator;
  /**
   * Why these characters are being dressed, for the wear ledger: a new chat
   * (`'chat-start'`, the default), a seat added or reactivated
   * (`'participant-added'`), or a merge (`'merge'`, which never credits a
   * wear — a merge stitches chats together and changes nobody's clothes).
   */
  source?: Extract<EquipSource, 'chat-start' | 'participant-added' | 'merge'>;
}

/** A resolved outfit plus the bundles dissolved to build it. */
interface ResolvedOutfit {
  slots: EquippedSlots;
  wornBundles: Array<{ id: string; leafIds: string[] }>;
}

/**
 * The bundle credit a manual selection claims: the client dissolved the
 * bundles itself and names them in `wornBundleIds`. Validated against the
 * character's pool and expanded here; the ledger still credits a bundle only
 * when one of its leaves was newly put on.
 */
function manualWornBundles(
  wornBundleIds: readonly string[] | undefined,
  pool: WearablePool,
): ResolvedOutfit['wornBundles'] {
  if (!wornBundleIds || wornBundleIds.length === 0) return [];
  const result: ResolvedOutfit['wornBundles'] = [];
  for (const id of new Set(wornBundleIds)) {
    const bundle = pool.wearable().find((item) => item.id === id);
    if (!bundle) continue;
    const leaves = dissolveCompositeToLeaves(bundle, pool.byId);
    if (leaves) result.push({ id: bundle.id, leafIds: leaves.map((leaf) => leaf.id) });
  }
  return result;
}

/** Total slot placements in a snapshot, for logging whether a pass changed it. */
function outfitSlotCount(slots: EquippedSlots): number {
  return WARDROBE_SLOT_TYPES.reduce((n, slot) => n + (slots[slot]?.length ?? 0), 0);
}

/**
 * Map a resolved outfit's per-slot leaf items into the lightweight preview DTO
 * the Green Room panel renders (no full `WardrobeItem` payloads over the wire).
 */
function toOutfitPreviewSlots(
  leafItemsBySlot: Record<WardrobeItemType, WardrobeItem[]>,
): OutfitPreviewSlots {
  const map = (items: WardrobeItem[]) =>
    items.map((i) => ({
      id: i.id,
      title: i.title,
      isComposite: isComposite(i),
    }));
  return Object.fromEntries(
    WARDROBE_SLOT_TYPES.map((slot) => [slot, map(leafItemsBySlot[slot] ?? [])]),
  ) as OutfitPreviewSlots;
}

/**
 * Apply outfit selections to a chat.
 * Processes each selection based on its mode:
 * - 'default': Load default wardrobe items and append each to the slots it covers
 * - 'manual': Use the provided slot assignments directly (already arrays)
 * - 'none': Set every slot to an empty array
 * - 'previous_chat': Copy equipped state from the source chat (continuation flow)
 * - 'llm_choose': Ask a cheap LLM to pick an outfit, fall back to defaults on
 *   failure, on an unflagged empty answer, or on `GREEN_ROOM_LLM_TIMEOUT_MS`
 *
 * Runs in two phases:
 *
 *  1. **Resolve, concurrently.** Every character's slots are worked out in
 *     parallel via `Promise.allSettled` — `llm_choose` is a network round trip
 *     apiece, and serially they added up (one stalled provider held the whole
 *     cast). Nothing is written here, and one character's failure can't cancel
 *     its siblings.
 *  2. **Commit, serially.** The chokepoint's slot write reads the chat's whole
 *     `equippedOutfit` map, sets one key, and writes it back, so concurrent
 *     writers would lose every entry but the last.
 *
 * Resolves only once every character has landed one way or the other. Never
 * throws: a character that can't be resolved or persisted is logged and left
 * as-is rather than failing the chat around them.
 */
export async function applyOutfitSelections(
  chatId: string,
  selections: OutfitSelection[],
  repos: Repos,
  context?: OutfitSelectionContext,
): Promise<void> {
  const projectTier = context?.projectTier ?? noMounts();

  // The project + General tiers are the same for every character in this
  // batch: read them at most once, lazily — a batch of `manual`/`none`
  // selections never pays for a wardrobe read at all. Each character's pool
  // adds their own vault and their own groups, memoised so a character whose
  // `llm_choose` falls back to defaults doesn't re-read anything.
  const sharedTiers = createSharedTierLoader(repos, projectTier);
  const poolByCharacter = new Map<string, Promise<WearablePool>>();
  const getPool = (characterId: string): Promise<WearablePool> => {
    let pending = poolByCharacter.get(characterId);
    if (!pending) {
      pending = loadWearablePool(repos, characterId, projectTier, {
        sharedTiers: sharedTiers(),
      });
      poolByCharacter.set(characterId, pending);
    }
    return pending;
  };

  /**
   * The character's default outfit. The whole pool goes along as the lookup, so
   * a default outfit whose pieces are all archived is known for one and left off.
   */
  const defaultOutfitFor = (pool: WearablePool): ResolvedOutfit => {
    const wearable = pool.wearable();
    const outfit = buildDefaultOutfitWithCredit(wearable, pool.byId.values());
    const putOn = new Set([
      ...allEquippedItemIds(outfit.slots),
      ...outfit.wornBundles.map((bundle) => bundle.id),
    ]);
    const leftOff = wearable.filter(
      (item) => item.isDefault && isComposite(item) && item.types.length > 0 && !putOn.has(item.id),
    );
    if (leftOff.length > 0) {
      logger.debug('[applyOutfitSelections] Default outfits left off: every piece is archived', {
        chatId,
        characterId: pool.characterId,
        bundleIds: leftOff.map((item) => item.id),
      });
    }
    return outfit;
  };

  /** Publish a resolved outfit to the Green Room. Never throws. */
  const publishPreview = async (
    characterId: string,
    characterName: string,
    slots: EquippedSlots,
  ): Promise<void> => {
    if (!context?.narrator) return;
    try {
      const resolved = resolveEquippedOutfitForCharacter(await getPool(characterId), slots);
      context.narrator.wardrobeResult(
        characterId,
        characterName,
        toOutfitPreviewSlots(resolved.leafItemsBySlot),
      );
    } catch (resolveError) {
      logger.warn('[applyOutfitSelections] Failed to resolve outfit for the Green Room preview', {
        chatId,
        characterId,
        error: getErrorMessage(resolveError, 'Unknown error'),
      });
    }
  };

  /**
   * Work out what a character should be wearing. Returns `null` when nothing
   * should be written at all (an unrecognised mode).
   *
   * Deliberately does **no** persistence: these run concurrently, and
   * the slot write is a read-modify-write of a single JSON column keyed by
   * character, so concurrent writers would drop each other's entries. The
   * caller commits the results serially afterwards.
   */
  const resolveSelection = async (
    selection: OutfitSelection,
  ): Promise<ResolvedOutfit | null> => {
    const { characterId, mode } = selection;

    switch (mode) {
      case 'default':
        return defaultOutfitFor(await getPool(characterId));

      case 'manual': {
        // The composer dissolves client-side and sends leaves; an outfit
        // picked from the quick-pick rides along in `wornBundleIds`.
        const wornBundles = selection.wornBundleIds?.length
          ? manualWornBundles(selection.wornBundleIds, await getPool(characterId))
          : [];
        return { slots: selection.slots ?? makeEmptyEquippedSlots(), wornBundles };
      }

      case 'none':
        return { slots: makeEmptyEquippedSlots(), wornBundles: [] };

      case 'previous_chat': {
        if (context?.sourceChatId) {
          try {
            const previousSlots = await repos.chats.getEquippedOutfitForCharacter(
              context.sourceChatId,
              characterId,
            );
            // A carry-over of leaves: the bundle was credited in the source chat.
            if (previousSlots) return { slots: previousSlots, wornBundles: [] };
          } catch (error) {
            logger.warn('[applyOutfitSelections] Failed to copy previous-chat outfit; falling back to default', {
              chatId,
              characterId,
              sourceChatId: context.sourceChatId,
              error: getErrorMessage(error, 'Unknown error'),
            });
          }
        } else {
          logger.warn('[applyOutfitSelections] previous_chat outfit mode requested without sourceChatId; falling back to default', {
            chatId,
            characterId,
          });
        }
        return defaultOutfitFor(await getPool(characterId));
      }

      case 'llm_choose': {
        let chosen: ResolvedOutfit | null = null;
        // Track whether we announced a consult so the fallback path can still
        // resolve the dialog's panel instead of leaving it spinning.
        let consulted = false;
        let consultedName = '';
        let deliberatelyUnclothed = false;

        if (context) {
          try {
            const character = await repos.characters.findById(characterId);
            // Candidates come from all three tiers: a character whose entire
            // wardrobe is shared used to fail this guard and fall through to
            // (empty) defaults without the LLM ever being consulted.
            const pool = await getPool(characterId);
            // Pronoun-aware, like every listing a character chooses from:
            // items meant for other pronouns are not offered.
            const offered = filterByPronounGuidance(pool.wearable(), character?.pronouns);
            const wardrobeItems = offered.items;
            if (offered.hiddenCount > 0) {
              logger.debug('[applyOutfitSelections] Pronoun guidance held items back from the green room', {
                chatId,
                characterId,
                hiddenCount: offered.hiddenCount,
              });
            }

            if (character && wardrobeItems.length > 0) {
              const resolved = selectGreenRoomLLM(
                await repos.connections.findAll(),
                context.cheapLLMConfig || DEFAULT_CHEAP_LLM_CONFIG,
              );

              if (resolved) {
                const cheapSelection = resolved.selection;

                // Narrate the slow bit: the dialog shows "Consulting the
                // wardrobe for <name>…" until the result lands.
                consulted = true;
                consultedName = character.name;
                context.narrator?.wardrobeStart(characterId, character.name);

                // Optional dressing instructions: nearest tier's
                // `Wardrobe/instructions.md` wins (character > group >
                // project > general) and the search stops there. Soft-fails
                // to null — instructions never block the outfit choice.
                const dressingInstructions = await resolveWardrobeInstructions({
                  characterMountPointId: character.characterDocumentMountPointId ?? null,
                  groupMountPointIds: pool.tiers.groupMountPointIds,
                  projectMountPointIds: pool.tiers.projectMountPointIds,
                }).catch(() => null);
                if (dressingInstructions) {
                  logger.debug('[applyOutfitSelections] Dressing instructions in play', {
                    chatId,
                    characterId,
                    tier: dressingInstructions.tier,
                    mountPointId: dressingInstructions.mountPointId,
                  });
                }

                // Subprompts ticked on for this seat ride into the green
                // room too. The chat row is already persisted at every call
                // site (creation, add-participant, merge), so the seat's
                // selection is readable here. Soft-fails to none.
                const subprompts = await resolveGreenRoomSubprompts(repos, chatId, characterId);
                if (subprompts.length > 0) {
                  logger.debug('[applyOutfitSelections] Subprompts in play for the green room', {
                    chatId,
                    characterId,
                    count: subprompts.length,
                  });
                }

                // What they arrived in lately, so the green room can steer
                // away from opening every chat in the same favourite.
                // Soft-fails to none.
                const recentOpenings = await loadRecentOpenings(repos, characterId, pool.byId, {
                  excludeChatId: chatId,
                });

                const startedAt = Date.now();
                const result = await withGreenRoomTimeout(
                  chooseLLMOutfit(
                    character.name,
                    character.description || null,
                    character.personality || null,
                    character.manifesto || null,
                    wardrobeItems,
                    context.scenarioText || null,
                    dressingInstructions?.content ?? null,
                    cheapSelection,
                    context.userId,
                    chatId,
                    characterId,
                    subprompts,
                    { recentOpenings },
                  ),
                );

                if (result === GREEN_ROOM_TIMED_OUT) {
                  logger.warn('[applyOutfitSelections] LLM outfit selection timed out, falling back to defaults', {
                    chatId,
                    characterId,
                    timeoutMs: GREEN_ROOM_LLM_TIMEOUT_MS,
                    poolSize: wardrobeItems.length,
                  });
                } else {
                  // `chooseLLMOutfit` never fails parsing — it drops ids it
                  // can't validate and still reports success. An all-empty
                  // answer therefore means either "nothing usable" or "naked on
                  // purpose", and only the model's own `deliberate` flag tells
                  // the two apart. Without it, dress them in their defaults.
                  // Only the *clothing* slots count here: a pick of nothing but
                  // a hairdo is still "chose nothing to wear".
                  const picked =
                    !!result.result &&
                    CLOTHING_SLOT_TYPES.some((slot) => result.result!.slots[slot].length > 0);
                  const declaredBare = result.result?.deliberatelyUnclothed === true;

                  if (result.success && result.result && (picked || declaredBare)) {
                    // The prompt lets the model pick a bundle outright; break
                    // it into its parts before it's stored, so the wardrobe
                    // reads as garments rather than an opaque card.
                    // Then make each garment occupy every slot it covers:
                    // the model often lists a dress only under "top", which
                    // left the bottom slot reading as bare.
                    // First, one outfit at a time: a second outfit set the
                    // model slipped in under one of its slots (a gown listed
                    // only under "hair") would otherwise go on whole.
                    const single = dropOverlappingEnsembles(result.result.slots, pool.byId);
                    if (single.droppedIds.length > 0) {
                      logger.info('[applyOutfitSelections] Dropped a second outfit from the green room pick', {
                        chatId,
                        characterId,
                        droppedIds: single.droppedIds,
                      });
                    }
                    const dissolved = dissolveCompositesInSlots(single.slots, pool.byId);
                    const spread = spreadAcrossCoveredSlots(dissolved.slots, pool.byId);
                    if (outfitSlotCount(spread) !== outfitSlotCount(dissolved.slots)) {
                      logger.debug('[applyOutfitSelections] Spread multi-slot picks across every slot they cover', {
                        chatId,
                        characterId,
                      });
                    }
                    chosen = { slots: spread, wornBundles: dissolved.wornBundles };
                    deliberatelyUnclothed = declaredBare && !picked;
                  } else {
                    logger.warn('[applyOutfitSelections] LLM outfit selection failed, falling back to defaults', {
                      chatId,
                      characterId,
                      error: result.error,
                      emptyResult: result.success && !picked,
                      poolSize: wardrobeItems.length,
                      elapsedMs: Date.now() - startedAt,
                    });
                  }
                }
              }
            }
          } catch (error) {
            logger.warn('[applyOutfitSelections] Error during LLM outfit selection, falling back to defaults', {
              chatId,
              characterId,
              error: getErrorMessage(error, 'Unknown error'),
            });
          }
        }

        if (chosen) {
          if (deliberatelyUnclothed) {
            logger.info('[applyOutfitSelections] Character is deliberately unclothed by LLM choice', {
              chatId,
              characterId,
            });
            context?.narrator?.log(`${consultedName} chose to wear nothing at all.`, 'info');
          }
          await publishPreview(characterId, consultedName, chosen.slots);
          return chosen;
        }

        const fallback = defaultOutfitFor(await getPool(characterId));
        // If we already told the dialog we were consulting this character,
        // resolve their panel with the default we fell back to (and note it).
        if (consulted && context?.narrator) {
          context.narrator.log(`${consultedName} settled on their usual attire.`, 'warn');
          await publishPreview(characterId, consultedName, fallback.slots);
        }
        return fallback;
      }

      default:
        logger.warn('[applyOutfitSelections] Unknown outfit selection mode', { chatId, characterId, mode });
        return null;
    }
  };

  // Resolve every character concurrently — the `llm_choose` path is a network
  // round trip apiece, and serially they added up (one stalled provider call
  // held up the whole cast). `allSettled` means we don't move on until every
  // character has landed one way or the other, and one character's blow-up
  // can't cancel its siblings.
  const resolved = await Promise.allSettled(selections.map(resolveSelection));

  // Commit serially, in the caller's order. The chokepoint's write reads the
  // chat's whole `equippedOutfit` map, sets one key, and writes it back —
  // running these concurrently would lose every entry but the last.
  const source = context?.source ?? 'chat-start';
  for (let i = 0; i < selections.length; i += 1) {
    const { characterId } = selections[i];
    const outcome = resolved[i];

    if (outcome.status === 'rejected') {
      logger.error('[applyOutfitSelections] Failed to resolve outfit; character left as-is', {
        chatId,
        characterId,
        error: getErrorMessage(outcome.reason, 'Unknown error'),
      });
      continue;
    }
    if (!outcome.value) continue;

    try {
      await repos.wardrobeWear.commitEquippedOutfit({
        chatId,
        characterId,
        nextSlots: outcome.value.slots,
        wornBundles: outcome.value.wornBundles,
        source,
      });
    } catch (error) {
      logger.error('[applyOutfitSelections] Failed to persist equipped outfit', {
        chatId,
        characterId,
        error: getErrorMessage(error, 'Unknown error'),
      });
      continue;
    }

    // The outfit history: entry 0 for a first arrival (an empty outfit is an
    // outfit), or max + 1 for a seat that returns. `settle` reads the slots
    // just written and never throws.
    await repos.wardrobeHistory.settle(chatId, characterId, { kind: 'append', provenance: { source } });
  }
}
