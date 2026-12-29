/**
 * Self-Inventory — section builders (the GATHER half).
 *
 * Each `build*Section` collects one slice of the introspection report into a
 * structured `SelfInventory*Section` object; the `resolve*IncludedParts` helpers
 * decide which sub-parts a request asks for. Rendering those objects to markdown
 * is `formatters.ts`'s job — nothing here touches presentation. The orchestrator
 * in `../self-inventory-handler.ts` wires the two together.
 */

import fs from 'fs';
import path from 'path';
import packageJson from '@/package.json';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { groupMountsFor } from '@/lib/mount-index/reach';
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool';
import { requireWholeReach } from '@/lib/mount-index/unread-tier';
import { isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import {
  buildSystemPrompt,
  type OtherParticipantInfo,
} from '@/lib/chat/context/system-prompt-builder';
import { resolveStandingInstructionsSection } from '@/lib/chat/context/standing-instructions';
import { resolveStandingFactsSection } from '@/lib/chat/context/standing-facts';
import { resolveConnectionProfile } from '@/lib/chat/connection-resolver';
import { resolveContextWindow } from '@/lib/llm/model-context-data';
import { isParticipantPresent } from '@/lib/schemas/chat.types';
import type { Character, ChatParticipantBase } from '@/lib/schemas/types';
import type { LoadedMemoriesContext } from '@/lib/chat/tool-executor';
import { formatScopedUri, formatDocStoreUri } from '@/lib/doc-edit/qtap-uri';
import { isDockerEnvironment, isElectronShell, getElectronShellVersion } from '@/lib/paths';
import { isDevelopment } from '@/lib/env';
import type {
  SelfInventoryVaultSection,
  SelfInventoryVaultCharacterSection,
  SelfInventoryVaultGroupsSection,
  SelfInventoryVaultGroup,
  SelfInventoryVaultIncludedParts,
  SelfInventoryVaultAccessIncludedParts,
  SelfInventoryVaultCoreFilesSection,
  SelfInventoryCoreFile,
  SelfInventoryVaultAccessSection,
  SelfInventoryVaultAccessCharacterSection,
  SelfInventoryVaultAccessGroupsSection,
  SelfInventoryGroupVaultAccess,
  SelfInventoryGroupVaultMember,
  SelfInventoryVaultAccessParticipant,
  SelfInventoryVaultAccessLevel,
  SelfInventoryMemorySection,
  SelfInventoryLoadedMemoriesSection,
  SelfInventoryChatSection,
  SelfInventoryPromptSection,
  SelfInventoryLastTurnSection,
  SelfInventoryCarinaSection,
  SelfInventoryQuilltapSection,
  SelfInventoryQuilltapIncludedParts,
  SelfInventoryRuntimeMode,
  SelfInventoryClientShell,
  SelfInventoryContextSection,
  SelfInventoryContextIncludedParts,
  SelfInventoryContextChat,
  SelfInventoryContextProject,
  SelfInventoryContextGroups,
  SelfInventoryContextGroup,
  SelfInventoryContextCharacters,
  SelfInventoryContextCharacter,
  SelfInventoryContextFiles,
  SelfInventoryContextFile,
  SelfInventoryContextMount,
  SelfInventorySection,
} from '../../self-inventory-tool';
import { getErrorMessage } from '@/lib/error-utils';
import { toolFailureText } from '@/lib/tool-failure';
import {
  roundPercent,
  mapVaultFiles,
  HIGH_IMPORTANCE_THRESHOLD,
  type SelfInventoryToolContext,
} from './helpers';
import { readEach } from '@/lib/database/repositories/read-each';
import { chatActivityAt } from '@/lib/chat/chat-activity';
import { CHARACTER_VAULT_FILE_PATHS } from '@/lib/characters/vault/layout';
import { CORE_VAULT_FILE_SUMMARIES } from '@/lib/services/character-field-semantics';
import { composeOutwardIdentity } from '@/lib/characters/public-identity';
import { openDocumentStanding, rowsOpenToCharacter } from '@/lib/tools/handlers/doc-edit/shared';
import { loadOutwardCast, ROOM_VIEWER, seatViewer } from '@/lib/characters/outward';

/**
 * The files of a store this report may name to the character: not one that is
 * closed to characters, which the document tools say is not there.
 */
async function vaultRowsFor(mountPointId: string, characterId: string, context: SelfInventoryToolContext) {
  const rows = await getRepositories().docMountFiles.findByMountPointId(mountPointId);
  return rowsOpenToCharacter(mountPointId, rows, {
    chatId: context.chatId, userId: context.userId, projectId: context.projectId, characterId,
  });
}

async function buildVaultCharacterSection(
  character: Character,
  context: SelfInventoryToolContext,
  includeAutomaticImages: boolean
): Promise<SelfInventoryVaultCharacterSection> {
  if (isMountIndexDegraded()) {
    return {
      available: false,
      reason: 'mount_index_degraded',
      message: 'Mount index database is in degraded mode.',
    };
  }

  const mountPointId = character.characterDocumentMountPointId;
  if (!mountPointId) {
    return {
      available: false,
      reason: 'no_vault',
      message: 'Character has no vault mount point.',
    };
  }

  const repos = getRepositories();
  const mountPoint = await repos.docMountPoints.findById(mountPointId);
  if (!mountPoint) {
    return {
      available: false,
      reason: 'no_vault',
      message: `Mount point ${mountPointId} not found.`,
    };
  }

  const rows = await vaultRowsFor(mountPointId, character.id, context);
  // Named, not `qtap://self/…`: this tool result is read by everyone in the
  // chat, and another reader's `self` is their own vault (bug 256).
  const files = mapVaultFiles(rows, mountPoint.name, includeAutomaticImages, true, (rel) =>
    formatDocStoreUri({ mountPointName: mountPoint.name, mountPointId: mountPoint.id, path: rel })
  );

  return {
    available: true,
    mountPointName: mountPoint.name,
    mountPointId: mountPoint.id,
    fileCount: files.length,
    files,
  };
}

/**
 * The nine core files of the character's vault — the overlay's single-file
 * paths, in its order — each with whether it exists and what belongs in it.
 * Matched case-insensitively, as the overlay's own lookups are. One that is
 * closed to characters is reported missing, as `doc_read_file` answers for it.
 */
async function buildVaultCoreFilesSection(
  character: Character,
  context: SelfInventoryToolContext
): Promise<SelfInventoryVaultCoreFilesSection> {
  if (isMountIndexDegraded()) {
    return {
      available: false,
      reason: 'mount_index_degraded',
      message: 'Mount index database is in degraded mode.',
    };
  }

  const mountPointId = character.characterDocumentMountPointId;
  if (!mountPointId) {
    return {
      available: false,
      reason: 'no_vault',
      message: 'Character has no vault mount point.',
    };
  }

  const repos = getRepositories();
  const mountPoint = await repos.docMountPoints.findById(mountPointId);
  if (!mountPoint) {
    return {
      available: false,
      reason: 'no_vault',
      message: `Mount point ${mountPointId} not found.`,
    };
  }

  const rows = await vaultRowsFor(mountPointId, character.id, context);
  const byLowerPath = new Map(rows.map((row) => [row.relativePath.toLowerCase(), row]));

  const files: SelfInventoryCoreFile[] = CHARACTER_VAULT_FILE_PATHS.map((corePath) => {
    const row = byLowerPath.get(corePath.toLowerCase());
    const foundPath = row?.relativePath ?? corePath;
    return {
      path: foundPath,
      exists: Boolean(row),
      fileSizeBytes: row ? row.fileSizeBytes : null,
      // Named, not `qtap://self/…` — see buildVaultCharacterSection (bug 256).
      uri: formatDocStoreUri({ mountPointName: mountPoint.name, mountPointId: mountPoint.id, path: foundPath }),
      holds: CORE_VAULT_FILE_SUMMARIES[corePath],
    };
  });

  logger.debug('self_inventory: core files resolved', {
    context: 'self-inventory-handler',
    characterId: character.id,
    present: files.filter((f) => f.exists).length,
    total: files.length,
  });

  return { available: true, mountPointName: mountPoint.name, files };
}

/** A group the calling character belongs to, with its resolved store ids. */
interface ResolvedGroup {
  groupId: string;
  groupName: string;
  /** Official store + any linked stores, de-duplicated. */
  mountPointIds: string[];
}

/**
 * Resolve the groups the character belongs to and each group's document
 * stores. Shared by `vault.groups`, `vaultAccess.groups`, and `context.groups`.
 * Memberships that cannot be read are an error, which the section reports: "you
 * are in no groups" would be a false answer.
 */
async function resolveMyGroups(characterId: string): Promise<ResolvedGroup[]> {
  // The shared group tier (`groupMountsFor`): a store linked to two of the
  // character's groups is credited to the first only. Groups with no stores
  // stay listed — this reports membership, not just reach.
  const { groups } = requireWholeReach(await groupMountsFor(characterId, { includeEmpty: true }), 'list your groups');
  const resolved: ResolvedGroup[] = groups.map(
    ({ group, mountPointIds }) => ({ groupId: group.id, groupName: group.name, mountPointIds }),
  );

  resolved.sort((a, b) => a.groupName.localeCompare(b.groupName));
  return resolved;
}

async function buildVaultGroupsSection(
  characterId: string,
  context: SelfInventoryToolContext,
  includeAutomaticImages: boolean
): Promise<SelfInventoryVaultGroupsSection> {
  if (isMountIndexDegraded()) {
    return {
      available: false,
      reason: 'mount_index_degraded',
      message: 'Mount index database is in degraded mode.',
    };
  }

  const repos = getRepositories();
  const groups = await resolveMyGroups(characterId);
  if (groups.length === 0) {
    return {
      available: false,
      reason: 'no_groups',
      message: 'You are not a member of any groups.',
    };
  }

  const out: SelfInventoryVaultGroup[] = [];
  const stores = await readEach(groups.flatMap((group) => group.mountPointIds), (id) => repos.docMountPoints.findById(id));
  for (const group of groups) {
    for (const mountPointId of group.mountPointIds) {
      const mountPoint = stores.rows.get(mountPointId);
      if (!mountPoint) continue;
      const rows = await vaultRowsFor(mountPointId, characterId, context);
      // A group store, not the acting character's own vault → address by name.
      const files = mapVaultFiles(rows, mountPoint.name, includeAutomaticImages, false, (rel) =>
        formatDocStoreUri({ mountPointName: mountPoint.name, mountPointId: mountPoint.id, path: rel })
      );
      out.push({
        groupId: group.groupId,
        groupName: group.groupName,
        mountPointId: mountPoint.id,
        mountPointName: mountPoint.name,
        fileCount: files.length,
        files,
      });
    }
  }

  const unreadStores = stores.unread.map(({ key }) => key);
  return { available: true, groups: out, ...(unreadStores.length > 0 ? { unreadStores } : {}) };
}

async function buildVaultAccessGroupsSection(
  characterId: string
): Promise<SelfInventoryVaultAccessGroupsSection> {
  const repos = getRepositories();
  const groups = await resolveMyGroups(characterId);
  if (groups.length === 0) {
    return {
      available: false,
      reason: 'no_groups',
      message: 'You are not a member of any groups.',
    };
  }

  const out: SelfInventoryGroupVaultAccess[] = [];
  for (const group of groups) {
    const members = await repos.groupCharacterMembers.findByGroupId(group.groupId);
    // A name is a column: a member whose vault cannot be read keeps it.
    const names = await repos.characters.findNamesByIds(members.map((m) => m.characterId));
    const memberInfos: SelfInventoryGroupVaultMember[] = [];
    const seen = new Set<string>();

    for (const member of members) {
      if (seen.has(member.characterId)) continue;
      seen.add(member.characterId);

      memberInfos.push({
        characterId: member.characterId,
        characterName: names.get(member.characterId) ?? 'Unknown',
        isSelf: member.characterId === characterId,
        access: 'read_write',
      });
    }

    memberInfos.sort((a, b) => {
      if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
      return a.characterName.localeCompare(b.characterName);
    });

    out.push({ groupId: group.groupId, groupName: group.groupName, members: memberInfos });
  }

  return { available: true, groups: out };
}

async function buildVaultAccessCharacterSection(
  character: Character,
  context: SelfInventoryToolContext
): Promise<SelfInventoryVaultAccessCharacterSection> {
  const repos = getRepositories();
  const chat = await repos.chats.findById(context.chatId);
  const sharedVaultsEnabled = Boolean(chat?.allowCrossCharacterVaultReads);

  if (!character.characterDocumentMountPointId) {
    return {
      available: false,
      sharedVaultsEnabled,
      message: 'Character has no vault mount point.',
    };
  }
  if (!chat) {
    return {
      available: false,
      sharedVaultsEnabled,
      message: 'Chat not found.',
    };
  }

  const mountPoint = await repos.docMountPoints.findById(character.characterDocumentMountPointId);
  if (!mountPoint) {
    return {
      available: false,
      sharedVaultsEnabled,
      message: `Mount point ${character.characterDocumentMountPointId} not found.`,
    };
  }

  const names = await repos.characters.findNamesByIds(
    chat.participants.map((p) => p.characterId).filter((id): id is string => !!id)
  );
  const participants: SelfInventoryVaultAccessParticipant[] = [];
  const seenCharacterIds = new Set<string>();

  for (const p of chat.participants) {
    if (p.type !== 'CHARACTER') continue;
    if (!p.characterId) continue;
    if (!isParticipantPresent(p.status)) continue;
    if (seenCharacterIds.has(p.characterId)) continue;
    seenCharacterIds.add(p.characterId);

    const isSelf = p.characterId === character.id;
    const isUser = p.controlledBy === 'user';

    // Self and the user persona always have read/write; the user reaches peer
    // vaults via document mode even when tool-level cross-character reads are
    // off. Other peer characters only get read access when shared vaults is on.
    let access: SelfInventoryVaultAccessLevel | null = null;
    if (isSelf || isUser) {
      access = 'read_write';
    } else if (sharedVaultsEnabled) {
      access = 'read_only';
    }
    if (!access) continue;

    participants.push({
      participantId: p.id,
      characterId: p.characterId,
      characterName: names.get(p.characterId) ?? 'Unknown',
      controlledBy: p.controlledBy,
      status: p.status,
      isSelf,
      access,
    });
  }

  // Sort: self first, then user persona, then others alphabetically.
  participants.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    const aUser = a.controlledBy === 'user' ? 0 : 1;
    const bUser = b.controlledBy === 'user' ? 0 : 1;
    if (aUser !== bUser) return aUser - bUser;
    return a.characterName.localeCompare(b.characterName);
  });

  return {
    available: true,
    mountPointName: mountPoint.name,
    sharedVaultsEnabled,
    participants,
  };
}

export function buildLoadedMemoriesSection(
  loaded: LoadedMemoriesContext | undefined
): SelfInventoryLoadedMemoriesSection {
  if (!loaded) {
    return {
      available: false,
      message: 'No loaded-memory data available for this turn (tool was invoked outside of a prompt-building flow).',
    };
  }
  return {
    available: true,
    semanticMemories: (loaded.semantic ?? []).map((m) => ({
      summary: m.summary,
      importance: m.importance,
      score: m.score,
      salience: m.salience,
    })),
    interCharacterMemories: (loaded.interCharacter ?? []).map((m) => ({
      aboutCharacterName: m.aboutCharacterName,
      summary: m.summary,
      importance: m.importance,
    })),
    recap: loaded.recap ?? null,
  };
}

export async function buildMemorySection(
  characterId: string
): Promise<SelfInventoryMemorySection> {
  const repos = getRepositories();
  const totalCount = await repos.memories.countByCharacterId(characterId);
  const highMemories = await repos.memories.findByImportance(
    characterId,
    HIGH_IMPORTANCE_THRESHOLD
  );
  const highImportanceCount = highMemories.length;
  const highImportancePercent =
    totalCount === 0 ? 0 : roundPercent((highImportanceCount / totalCount) * 100);

  return {
    available: true,
    totalCount,
    highImportanceCount,
    highImportancePercent,
    threshold: HIGH_IMPORTANCE_THRESHOLD,
  };
}

export async function buildChatsSection(
  characterId: string
): Promise<SelfInventoryChatSection> {
  const repos = getRepositories();
  const chats = await repos.chats.findByCharacterId(characterId);
  if (chats.length === 0) {
    return {
      available: true,
      chatCount: 0,
      earliestCreatedAt: null,
      latestActivityAt: null,
    };
  }

  let earliestMs = Number.POSITIVE_INFINITY;
  let latestMs = Number.NEGATIVE_INFINITY;
  let earliestIso: string | null = null;
  let latestIso: string | null = null;

  for (const chat of chats) {
    const createdMs = Date.parse(chat.createdAt);
    if (Number.isFinite(createdMs) && createdMs < earliestMs) {
      earliestMs = createdMs;
      earliestIso = chat.createdAt;
    }

    const activityIso = chatActivityAt(chat);
    const activityMs = Date.parse(activityIso);
    if (Number.isFinite(activityMs) && activityMs > latestMs) {
      latestMs = activityMs;
      latestIso = activityIso;
    }
  }

  return {
    available: true,
    chatCount: chats.length,
    earliestCreatedAt: earliestIso,
    latestActivityAt: latestIso,
  };
}

interface ResolvedRespondingContext {
  respondingParticipant: ChatParticipantBase;
  otherParticipants: OtherParticipantInfo[] | undefined;
  userCharacter: { name: string; description: string } | null;
}

/** Every seat's character, read in one batch. Seats whose character cannot be read are left out. */
async function readSeatCharacters(chat: {
  id: string;
  participants: ChatParticipantBase[];
}): Promise<Map<string, Character>> {
  const ids = [
    ...new Set(
      chat.participants
        .filter((p) => p.type === 'CHARACTER' && p.characterId)
        .map((p) => p.characterId as string)
    ),
  ];
  const out = new Map<string, Character>();
  if (ids.length === 0) return out;
  try {
    for (const c of await getRepositories().characters.findByIds(ids)) out.set(c.id, c);
  } catch (err) {
    logger.debug('self_inventory: could not read the seats\' characters', {
      context: 'self-inventory-handler',
      chatId: chat.id,
      error: getErrorMessage(err),
    });
  }
  return out;
}

async function resolveRespondingContext(
  chat: { id: string; participants: ChatParticipantBase[] },
  context: SelfInventoryToolContext
): Promise<ResolvedRespondingContext | null> {
  const respondingParticipant =
    chat.participants.find((p) => p.id === context.callingParticipantId) ??
    chat.participants.find(
      (p) =>
        p.type === 'CHARACTER' &&
        p.characterId === context.characterId &&
        p.controlledBy !== 'user'
    ) ??
    chat.participants.find(
      (p) => p.type === 'CHARACTER' && p.characterId === context.characterId
    );

  if (!respondingParticipant) {
    return null;
  }

  // The room as the calling seat knows it (the outward door), from one read
  // of every seat's character.
  const real = await readSeatCharacters(chat);
  const cast = await loadOutwardCast(chat, seatViewer(respondingParticipant.id), { characters: real, charactersOnly: true });
  logger.debug('self_inventory: loaded the caller\'s cast', {
    context: 'self-inventory-handler',
    chatId: chat.id,
    respondingParticipantId: respondingParticipant.id,
    seats: cast.seated().length,
  });

  // User persona: a CHARACTER participant that is controlled by the user.
  let userCharacter: { name: string; description: string } | null = null;
  const userParticipant = chat.participants.find(
    (p) => p.type === 'CHARACTER' && p.controlledBy === 'user'
  );
  if (userParticipant?.characterId) {
    const binding = cast.userBinding({ participantId: userParticipant.id });
    if (binding) {
      userCharacter = { name: binding.name, description: binding.description };
    }
  }

  // Other participants for multi-character chats: the other LLM seats still
  // in the room, as the caller knows them.
  let otherParticipants: OtherParticipantInfo[] | undefined;
  const otherCharacterParticipants = chat.participants.filter(
    (p) =>
      p.type === 'CHARACTER' &&
      p.id !== respondingParticipant.id &&
      p.controlledBy !== 'user'
  );
  if (otherCharacterParticipants.length > 0) {
    const others: OtherParticipantInfo[] = [];
    for (const p of otherCharacterParticipants) {
      if (p.status === 'removed') continue;
      const seat = cast.seat(p.id);
      if (!seat) continue;
      const o = seat.outward;
      others.push({
        name: o.name,
        aliases: o.aliases.length > 0 ? o.aliases : undefined,
        pronouns: o.pronouns || undefined,
        // The title only for a seat the caller can place (the door decides).
        description: o.title || o.description || undefined,
        type: 'CHARACTER',
        status: p.status as OtherParticipantInfo['status'],
      });
    }
    otherParticipants = others.length > 0 ? others : undefined;
  }

  return { respondingParticipant, otherParticipants, userCharacter };
}

export async function buildPromptSection(
  character: Character,
  context: SelfInventoryToolContext
): Promise<SelfInventoryPromptSection> {
  const repos = getRepositories();
  const chat = await repos.chats.findById(context.chatId);
  if (!chat) {
    return {
      available: false,
      systemPrompt: null,
      characterCount: 0,
      approxTokens: null,
      message: 'Chat not found.',
    };
  }

  const resolved = await resolveRespondingContext(chat, context);
  if (!resolved) {
    return {
      available: false,
      systemPrompt: null,
      characterCount: 0,
      approxTokens: null,
      message: 'Responding participant not found for character in this chat.',
    };
  }

  const { respondingParticipant, userCharacter } = resolved;

  let roleplayTemplate: { systemPrompt: string } | null = null;
  if (chat.roleplayTemplateId) {
    try {
      const tpl = await repos.roleplayTemplates.findById(chat.roleplayTemplateId);
      if (tpl && typeof (tpl as { systemPrompt?: unknown }).systemPrompt === 'string') {
        roleplayTemplate = { systemPrompt: (tpl as { systemPrompt: string }).systemPrompt };
      }
    } catch (err) {
    }
  }

  // Deliberately omits `tabooPhrases`: this is introspection, not a live turn,
  // and the async instance-settings read isn't worth threading through for a
  // reporting path. The reconstructed prompt is therefore missing the Taboo
  // section a real turn would carry — a known, accepted fidelity gap.
  //
  // Standing instructions (project + group `instructions`) ARE included:
  // they are substantive conduct guidance a character should be able to
  // introspect, and the repos are already in hand. Fails soft like the live
  // path.
  const standingInstructions = await resolveStandingInstructionsSection({
    projectId: chat.projectId ?? null,
    characterId: character.id,
  });
  const standingFacts = await resolveStandingFactsSection({
    projectId: chat.projectId ?? null,
    characterId: character.id,
  });

  const systemPrompt = buildSystemPrompt({
    character,
    userCharacter,
    roleplayTemplate,
    selectedSystemPromptId: respondingParticipant.selectedSystemPromptId ?? null,
    timestampConfig: chat.timestampConfig ?? null,
    isInitialMessage: false,
    scenarioText: chat.scenarioText ?? null,
    standingInstructions,
    standingFacts,
  });

  const characterCount = systemPrompt.length;
  const approxTokens = Math.round(characterCount / 4);

  return {
    available: true,
    systemPrompt,
    characterCount,
    approxTokens,
  };
}

export async function buildLastTurnSection(
  character: Character,
  context: SelfInventoryToolContext
): Promise<SelfInventoryLastTurnSection> {
  const repos = getRepositories();
  // The newest log row for this chat is the last turn; ask for that row only.
  const [lastLog] = await repos.llmLogs.findPage({ kind: 'chat', chatId: context.chatId }, 1);
  logger.debug('Self-inventory last turn read', { chatId: context.chatId, found: !!lastLog });

  if (lastLog) {
    const provider = lastLog.provider;
    const modelName = lastLog.modelName;
    const usage = lastLog.usage ?? null;
    const promptTokens = usage?.promptTokens ?? null;
    const completionTokens = usage?.completionTokens ?? null;
    const totalTokens = usage?.totalTokens ?? null;

    let contextWindow: number | null = null;
    try {
      // The window the turn was planned against is the profile's: its Max
      // Context, or the one its local server gave (#993). A profile since moved
      // to another model says nothing about the logged one.
      const profile = lastLog.connectionProfileId
        ? await repos.connections.findById(lastLog.connectionProfileId)
        : null;
      const sameModel = profile?.provider === provider && profile.modelName === modelName;
      contextWindow = resolveContextWindow(provider, modelName, sameModel ? profile : null);
      logger.debug('Self-inventory last turn window', { provider, modelName, contextWindow, fromProfile: sameModel });
    } catch (err) {
      logger.warn('Self-inventory could not work out the last turn\'s context window', {
        chatId: context.chatId,
        provider,
        modelName,
        error: getErrorMessage(err),
      });
    }

    const utilizationPercent =
      totalTokens !== null && contextWindow && contextWindow > 0
        ? roundPercent((totalTokens / contextWindow) * 100)
        : null;

    return {
      available: true,
      source: 'llm_log',
      provider,
      modelName,
      promptTokens,
      completionTokens,
      totalTokens,
      contextWindow,
      utilizationPercent,
      loggedAt: lastLog.createdAt,
    };
  }

  // Fallback: resolve the profile that *would* run and report its shape.
  const chat = await repos.chats.findById(context.chatId);
  if (!chat) {
    return {
      available: false,
      source: null,
      provider: null,
      modelName: null,
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      contextWindow: null,
      utilizationPercent: null,
      loggedAt: null,
      message: 'Chat not found.',
    };
  }

  const participant =
    chat.participants.find((p) => p.id === context.callingParticipantId) ??
    chat.participants.find(
      (p) => p.type === 'CHARACTER' && p.characterId === context.characterId
    );
  if (!participant) {
    return {
      available: false,
      source: null,
      provider: null,
      modelName: null,
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      contextWindow: null,
      utilizationPercent: null,
      loggedAt: null,
      message: 'No LLM log and responding participant not found.',
    };
  }

  try {
    const profileId = resolveConnectionProfile(participant, character);
    const profile = await repos.connections.findById(profileId);
    if (!profile) {
      return {
        available: false,
        source: null,
        provider: null,
        modelName: null,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        contextWindow: null,
        utilizationPercent: null,
        loggedAt: null,
        message: `No LLM log and connection profile ${profileId} not found.`,
      };
    }

    const contextWindow = resolveContextWindow(profile.provider, profile.modelName, profile);

    return {
      available: true,
      source: 'profile_fallback',
      provider: profile.provider,
      modelName: profile.modelName,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      contextWindow,
      utilizationPercent: 0,
      loggedAt: null,
    };
  } catch (err) {
    return {
      available: false,
      source: null,
      provider: null,
      modelName: null,
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      contextWindow: null,
      utilizationPercent: null,
      loggedAt: null,
      message: `No LLM log and profile resolution failed: ${toolFailureText(err, 'self_inventory')}`,
    };
  }
}

export async function buildCarinaSection(
  characterId: string
): Promise<SelfInventoryCarinaSection> {
  const repos = getRepositories();

  // canBeCarina is a DB column, not a vault field — use the overlay-free raw
  // read so a single broken character vault can't sink the whole listing. This
  // mirrors the orchestrator's per-turn Carina-answerer probe.
  const rawCharacters = await repos.characters.findAllRaw();

  const selfEnabled = rawCharacters.some(
    (c) => c.id === characterId && !c.archivedAt && c.canBeCarina === true
  );

  // A Carina line opens when EITHER side is an answerer. So an enabled self can
  // reach EVERY other character; a non-enabled self can reach only the answerers.
  const others = rawCharacters.filter((c) => c.id !== characterId && !c.archivedAt);
  const pool = selfEnabled ? others : others.filter((c) => c.canBeCarina === true);

  const reachable = pool
    .map((c) => ({ name: c.name, isAnswerer: c.canBeCarina === true }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { available: true, selfEnabled, reachable };
}

function resolveRuntimeMode(): SelfInventoryRuntimeMode {
  const shell = isElectronShell();
  const docker = isDockerEnvironment();

  if (shell && docker) return 'electron-docker';
  if (shell) return 'electron';
  if (docker) return 'docker';
  if (isDevelopment) return 'local-dev';
  return 'local-production';
}

function resolveClientShell(): SelfInventoryClientShell {
  const shellVersion = getElectronShellVersion();
  if (shellVersion) return { type: 'electron', shellVersion };
  if (isElectronShell()) return { type: 'electron', shellVersion: 'unknown' };
  return { type: 'browser' };
}

function parseSemanticVersion(version: string): [number, number, number] {
  const base = version.split('-')[0];
  const parts = base.split('.').map(Number);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

function findReleaseNotesFile(version: string): { filePath: string; version: string } | null {
  const releasesDir = path.join(process.cwd(), 'docs', 'releases');

  let files: string[];
  try {
    files = fs.readdirSync(releasesDir).filter((f) => f.endsWith('.md'));
  } catch {
    return null;
  }

  const [targetMajor, targetMinor, targetPatch] = parseSemanticVersion(version);

  const candidates: { file: string; version: string; major: number; minor: number; patch: number }[] = [];
  for (const file of files) {
    const stem = file.replace(/\.md$/, '');
    const parts = stem.split('.').map(Number);
    if (parts.some(isNaN)) continue;

    const major = parts[0] ?? 0;
    const minor = parts[1] ?? 0;
    const patch = parts[2] ?? 0;

    if (
      major < targetMajor ||
      (major === targetMajor && minor < targetMinor) ||
      (major === targetMajor && minor === targetMinor && patch <= targetPatch)
    ) {
      candidates.push({ file, version: stem, major, minor, patch });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.major !== b.major) return b.major - a.major;
    if (a.minor !== b.minor) return b.minor - a.minor;
    return b.patch - a.patch;
  });

  return {
    filePath: path.join(releasesDir, candidates[0].file),
    version: candidates[0].version,
  };
}

export function buildQuilltapSection(
  includedParts: SelfInventoryQuilltapIncludedParts
): SelfInventoryQuilltapSection {
  // The top-level identity (version + runtime + clientShell) is always cheap
  // to compute and lives at the top of the section header in the formatter,
  // so we resolve it unconditionally. The two file reads (release notes,
  // changelog) are skipped when not requested — saves an fs.readFileSync on
  // a potentially large changelog when the caller only asked for the version.
  const version = packageJson.version;
  const runtimeMode = resolveRuntimeMode();
  const clientShell = resolveClientShell();

  let releaseNotes: string | null = null;
  let releaseNotesVersion: string | null = null;
  if (includedParts.releaseNotes) {
    const found = findReleaseNotesFile(version);
    if (found) {
      try {
        releaseNotes = fs.readFileSync(found.filePath, 'utf-8');
        releaseNotesVersion = found.version;
      } catch {
        // File disappeared between readdir and readFile
      }
    }
  }

  let changelog: string | null = null;
  if (includedParts.changelog) {
    try {
      changelog = fs.readFileSync(path.join(process.cwd(), 'docs', 'CHANGELOG.md'), 'utf-8');
    } catch {
      // Changelog not available (e.g. standalone/Docker build without docs)
    }
  }

  return {
    available: true,
    includedParts,
    version,
    runtimeMode,
    clientShell,
    releaseNotes,
    releaseNotesVersion,
    changelog,
  };
}

export function resolveQuilltapIncludedParts(
  requested: Set<SelfInventorySection>
): SelfInventoryQuilltapIncludedParts | null {
  const wantsAll = requested.has('quilltap');
  const wantsVersion = wantsAll || requested.has('quilltap.version');
  const wantsReleaseNotes = wantsAll || requested.has('quilltap.releaseNotes');
  const wantsChangelog = wantsAll || requested.has('quilltap.changelog');

  if (!wantsVersion && !wantsReleaseNotes && !wantsChangelog) {
    return null;
  }

  return {
    version: wantsVersion,
    releaseNotes: wantsReleaseNotes,
    changelog: wantsChangelog,
  };
}

export async function buildVaultWrapper(
  character: Character,
  context: SelfInventoryToolContext,
  parts: SelfInventoryVaultIncludedParts,
  includeAutomaticImages: boolean
): Promise<SelfInventoryVaultSection> {
  const out: SelfInventoryVaultSection = { includedParts: parts };
  if (parts.character) {
    out.character = await buildVaultCharacterSection(character, context, includeAutomaticImages).catch(
      (err) => ({
        available: false as const,
        reason: 'error' as const,
        message: toolFailureText(err, 'self_inventory'),
      })
    );
  }
  if (parts.groups) {
    out.groups = await buildVaultGroupsSection(character.id, context, includeAutomaticImages).catch(
      (err) => ({
        available: false as const,
        reason: 'error' as const,
        message: toolFailureText(err, 'self_inventory'),
      })
    );
  }
  if (parts.coreFiles) {
    out.coreFiles = await buildVaultCoreFilesSection(character, context).catch((err) => ({
      available: false as const,
      reason: 'error' as const,
      message: toolFailureText(err, 'self_inventory'),
    }));
  }
  return out;
}

export async function buildVaultAccessWrapper(
  character: Character,
  context: SelfInventoryToolContext,
  parts: SelfInventoryVaultAccessIncludedParts
): Promise<SelfInventoryVaultAccessSection> {
  const out: SelfInventoryVaultAccessSection = { includedParts: parts };
  if (parts.character) {
    out.character = await buildVaultAccessCharacterSection(character, context).catch((err) => ({
      available: false as const,
      sharedVaultsEnabled: false,
      message: toolFailureText(err, 'self_inventory'),
    }));
  }
  if (parts.groups) {
    out.groups = await buildVaultAccessGroupsSection(character.id).catch((err) => ({
      available: false as const,
      reason: 'error' as const,
      message: toolFailureText(err, 'self_inventory'),
    }));
  }
  return out;
}

async function resolveMountNames(
  mountPointIds: string[]
): Promise<SelfInventoryContextMount[]> {
  const repos = getRepositories();
  const { rows, unread } = await readEach(mountPointIds, (id) => repos.docMountPoints.findById(id));
  return [
    ...[...rows.values()].map((mp) => ({ mountPointId: mp.id, name: mp.name })),
    ...unread.map(({ key }) => ({ mountPointId: key, name: null })),
  ];
}

async function buildContextProject(
  projectId: string | null | undefined
): Promise<SelfInventoryContextProject> {
  if (!projectId) return { available: true, present: false };

  const repos = getRepositories();
  const project = await repos.projects.findById(projectId);
  if (!project) return { available: true, present: false };

  // The project tier as every reach walk sees it: official store first, then
  // every linked store.
  const { mountPointIds } = requireWholeReach(await resolveProjectMountPointIds(projectId), "list the project's stores");

  const mountPoints = await resolveMountNames(mountPointIds);
  return { available: true, present: true, id: project.id, name: project.name, mountPoints };
}

async function buildContextGroups(characterId: string): Promise<SelfInventoryContextGroups> {
  const groups = await resolveMyGroups(characterId);
  const out: SelfInventoryContextGroup[] = [];
  for (const group of groups) {
    const mountPoints = await resolveMountNames(group.mountPointIds);
    out.push({ id: group.groupId, name: group.groupName, mountPoints });
  }
  return { available: true, groups: out };
}

async function buildContextCharacters(
  self: Character,
  chat: { id: string; participants: ChatParticipantBase[] } | null,
  callingParticipantId?: string | null
): Promise<SelfInventoryContextCharacters> {
  if (!chat) return { available: false, message: 'Chat not found.' };

  const out: SelfInventoryContextCharacter[] = [];
  const seen = new Set<string>();

  // The others present with the caller, as the caller's seat knows them.
  const callerSeat =
    chat.participants.find((p) => p.id === callingParticipantId) ??
    chat.participants.find((p) => p.type === 'CHARACTER' && p.characterId === self.id);
  const cast = await loadOutwardCast(chat, callerSeat ? seatViewer(callerSeat.id) : ROOM_VIEWER, {
    characters: [self],
  });
  logger.debug('self_inventory: context.characters from the caller\'s cast', {
    context: 'self-inventory-handler',
    chatId: chat.id,
    viewer: cast.viewer.kind,
    present: cast.present().length,
  });

  for (const p of chat.participants) {
    if (p.type !== 'CHARACTER') continue;
    if (!p.characterId) continue;
    if (!isParticipantPresent(p.status)) continue;
    if (p.characterId === self.id) continue; // others present with you, not yourself
    if (seen.has(p.characterId)) continue;
    seen.add(p.characterId);

    const seat = cast.seat(p.id);
    if (!seat) {
      logger.debug('self_inventory: context.characters skipping unavailable character', {
        context: 'self-inventory-handler',
        characterId: p.characterId,
      });
      continue;
    }
    const o = seat.outward;

    out.push({
      id: o.knownCharacterId ?? p.id,
      name: o.name,
      aliases: o.aliases,
      // The public identity: age, public progressions and pronouns, then identity.md.
      identity: composeOutwardIdentity(o, o.identity) || null,
      isUserPersona: p.controlledBy === 'user',
    });
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return { available: true, characters: out };
}

/**
 * Build the canonical qtap:// URI for a chat-context document from the triple
 * stored on the chat_documents row. The row carries only the mount-point
 * *name*, so document-store URIs use the name form; that is enough for a
 * copy-pasteable hint. An older row may carry the reserved 'self' literal (or
 * null): that named the OPENER's vault, and printed as `qtap://self/…` it
 * would send every other reader into their own (bug 256), so such a row gets
 * no URI at all.
 */
function buildContextFileUri(
  scope: 'project' | 'document_store' | 'general',
  mountPoint: string | null,
  filePath: string
): string {
  if (scope === 'project' || scope === 'general') {
    return formatScopedUri(scope, filePath);
  }
  if (!mountPoint || mountPoint.toLowerCase() === 'self') return '';
  return formatDocStoreUri({ mountPointName: mountPoint, mountPointId: '', path: filePath });
}

function buildHowToReach(uri: string, filePath: string): string {
  if (!uri) {
    return `unknown store: "${filePath}" was opened from someone's own vault before stores were recorded by name; find it with doc_list_files in the vault you mean`;
  }
  return `doc_read_file({ uri: "${uri}" })`;
}

/** The documents open in the chat, but not one the operator has open that is closed to characters. */
async function buildContextFiles(
  characterId: string,
  context: SelfInventoryToolContext,
  projectId: string | null
): Promise<SelfInventoryContextFiles> {
  const repos = getRepositories();
  const rows = await repos.chatDocuments.findByChatId(context.chatId);
  const docs: typeof rows = [];
  let unchecked = 0;
  for (const row of rows) {
    const standing = await openDocumentStanding(row, { projectId: projectId ?? undefined, characterId });
    if (standing === 'open') docs.push(row);
    if (standing === 'unchecked') unchecked++;
  }
  logger.debug('self_inventory: documents open in the chat', {
    context: 'self-inventory-handler', chatId: context.chatId, open: rows.length, named: docs.length, unchecked,
  });
  const files: SelfInventoryContextFile[] = docs
    .map((d) => {
      const uri = buildContextFileUri(d.scope, d.mountPoint ?? null, d.filePath);
      return {
        scope: d.scope,
        mountPoint: d.mountPoint ?? null,
        filePath: d.filePath,
        displayTitle: d.displayTitle ?? null,
        uri,
        howToReach: buildHowToReach(uri, d.filePath),
      };
    })
    .sort((a, b) => a.filePath.localeCompare(b.filePath));

  return { available: true, files, ...(unchecked > 0 ? { unchecked } : {}) };
}

export async function buildContextSection(
  character: Character,
  context: SelfInventoryToolContext,
  parts: SelfInventoryContextIncludedParts
): Promise<SelfInventoryContextSection> {
  const repos = getRepositories();
  const out: SelfInventoryContextSection = { includedParts: parts };
  const chat = await repos.chats.findById(context.chatId);

  if (parts.chat) {
    const chatSection: SelfInventoryContextChat = chat
      ? { available: true, chatId: chat.id, title: chat.title ?? null }
      : { available: false, chatId: context.chatId, title: null, message: 'Chat not found.' };
    out.chat = chatSection;
  }

  if (parts.project) {
    out.project = await buildContextProject(context.projectId ?? chat?.projectId ?? null).catch(
      (err) => ({ available: false as const, message: toolFailureText(err, 'self_inventory') })
    );
  }

  if (parts.groups) {
    out.groups = await buildContextGroups(character.id).catch((err) => ({
      available: false as const,
      message: toolFailureText(err, 'self_inventory'),
    }));
  }

  if (parts.characters) {
    out.characters = await buildContextCharacters(character, chat, context.callingParticipantId).catch((err) => ({
      available: false as const,
      message: toolFailureText(err, 'self_inventory'),
    }));
  }

  if (parts.files) {
    out.files = await buildContextFiles(character.id, context, context.projectId ?? chat?.projectId ?? null).catch((err) => ({
      available: false as const,
      message: toolFailureText(err, 'self_inventory'),
    }));
  }

  return out;
}

export function resolveVaultIncludedParts(
  requested: Set<SelfInventorySection>
): SelfInventoryVaultIncludedParts | null {
  const wantsAll = requested.has('vault');
  const character = wantsAll || requested.has('vault.character');
  const groups = wantsAll || requested.has('vault.groups');
  const coreFiles = wantsAll || requested.has('vault.coreFiles');
  if (!character && !groups && !coreFiles) return null;
  return { character, groups, coreFiles };
}

export function resolveVaultAccessIncludedParts(
  requested: Set<SelfInventorySection>
): SelfInventoryVaultAccessIncludedParts | null {
  const wantsAll = requested.has('vaultAccess');
  const character = wantsAll || requested.has('vaultAccess.character');
  const groups = wantsAll || requested.has('vaultAccess.groups');
  if (!character && !groups) return null;
  return { character, groups };
}

export function resolveContextIncludedParts(
  requested: Set<SelfInventorySection>
): SelfInventoryContextIncludedParts | null {
  const wantsAll = requested.has('context');
  const chat = wantsAll || requested.has('context.chat');
  const project = wantsAll || requested.has('context.project');
  const groups = wantsAll || requested.has('context.groups');
  const characters = wantsAll || requested.has('context.characters');
  const files = wantsAll || requested.has('context.files');
  if (!chat && !project && !groups && !characters && !files) return null;
  return { chat, project, groups, characters, files };
}
