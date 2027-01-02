/**
 * Tools API v1
 *
 * GET /api/v1/tools - List all available LLM tools for per-chat settings
 * GET /api/v1/tools?chatId=xxx - List tools with availability info for a specific chat
 *
 * Returns both built-in tools and plugin-provided tools. The built-ins — which
 * are listed, their display metadata, definitions and availability rules — are
 * `BUILT_IN_TOOL_PICKER` (`lib/tools/tool-picker.ts`), beside the tool
 * definitions; this route maps over it and adds the plugin tools.
 *
 * When chatId is provided, each tool carries `available` (and
 * `unavailableReason`) from the picker entry's `requires` list, and
 * `withheldForRoom` when a character's last turn left it out for room
 * (`lib/tools/tool-room-record.ts`).
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { successResponse, serverError } from '@/lib/api/responses';
import type { AvailableTool, ToolListResponse } from '@/lib/api/contract/responses/tools';
import { toolRegistry, type PluginToolListing } from '@/lib/plugins/tool-registry';
import { loadSavedToolConfigs } from '@/lib/plugins/tool-configs';
import { isWebSearchConfigured } from '@/lib/tools/handlers/web-search-handler';
import {
  BUILT_IN_TOOL_PICKER,
  listedPickerTools,
  toolAvailability,
  type ToolAvailabilityContext,
} from '@/lib/tools/tool-picker';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { isWhisperableChat } from '@/lib/chat/turn-manager';
import { toolRoomRecordsFor } from '@/lib/tools/tool-room-record';
import { readOr } from '@/lib/database/repositories/read-or';
import { isUnreadableError } from '@/lib/database/repository-errors';

/**
 * GET /api/v1/tools
 * GET /api/v1/tools?chatId=xxx
 * List all available LLM tools that can be enabled/disabled per chat
 */
export const GET = createContextHandler(async (req: Request, { user, repos }) => {
  try {
    const chatId = requestUrl(req).searchParams.get('chatId');
    const includeSchemas = requestUrl(req).searchParams.get('includeSchemas') === 'true';
    // Built-in tools come from the picker table beside their definitions
    // (`lib/tools/tool-picker.ts`); this route only maps over it.
    const tools: AvailableTool[] = listedPickerTools().map(([id, entry]) => ({
      id,
      name: entry.name,
      description: entry.description,
      source: 'built-in' as const,
      category: entry.category,
      userInvocable: true,
      ...(includeSchemas && entry.definition.function.parameters
        ? { parameters: entry.definition.function.parameters }
        : {}),
    }));

    // If chatId provided, get chat context for availability checks
    let chatContext: ToolAvailabilityContext | null = null;

    if (chatId) {
      try {
        const chat = await repos.chats.findById(chatId);
        if (chat) {
          // Check for image profile on character participant
          const characterParticipant = chat.participants.find(
            p => p.type === 'CHARACTER' && p.isActive
          );
          const hasImageProfile = !!chat.imageProfileId || !!characterParticipant?.imageProfileId;

          // Check if chat is in a project
          const hasProject = !!chat.projectId;

          // Check if connection profile allows web search
          let allowsWebSearch = false;
          if (characterParticipant?.connectionProfileId) {
            const { connectionProfileId } = characterParticipant;
            const connectionProfile = await readOr(
              null, () => repos.connections.findById(connectionProfileId), 'web search is listed as not allowed by the profile',
            );
            allowsWebSearch = !!connectionProfile?.allowWebSearch;
          }

          // Whisper needs somebody to whisper past (#775): the turn's own rule.
          const isMultiCharacter = isWhisperableChat(chat.participants);

          // Check wardrobe capability flags from character (default: enabled when null)
          let canDressThemselves = true;
          let canCreateOutfits = true;
          let canManageInventory = true;
          let canEditMemories = false;
          if (characterParticipant?.characterId) {
            const { characterId } = characterParticipant;
            const character = await readOr(
              null, () => repos.characters.findById(characterId), 'the tools are listed with the default permissions of a character',
            );
            if (character) {
              canDressThemselves = character.canDressThemselves !== false;
              canCreateOutfits = character.canCreateOutfits !== false;
              canManageInventory = character.canManageInventory !== false;
              canEditMemories = character.canEditMemories === true;
            }
          }

          // Check if project has linked document stores
          let hasDocumentStores = false;
          const { projectId } = chat;
          if (projectId) {
            const mountLinks = await readOr(
              [], () => repos.projectDocMountLinks.findByProjectId(projectId), 'the document tools are listed as having no stores',
            );
            hasDocumentStores = mountLinks.length > 0;
          }

          chatContext = {
            hasImageProfile,
            hasProject,
            hasDocumentStores,
            allowsWebSearch,
            webSearchConfigured: allowsWebSearch && (await isWebSearchConfigured(user.id)),
            isMultiCharacter,
            canDressThemselves,
            canCreateOutfits,
            canManageInventory,
            canEditMemories,
          };
        }
      } catch (chatError) {
        // Without the chat every tool would be listed as available in it.
        if (isUnreadableError(chatError)) throw chatError;
        logger.warn('[Tools v1] Failed to load chat for availability check', {
          chatId,
          error: getErrorMessage(chatError),
        });
      }
    }

    // Add plugin tools from the tool registry
    let listings: PluginToolListing[] = [];

    // Load user's plugin configurations to get properly configured tools,
    // keyed by each plugin's registry key through the plugin that owns it (#578).
    // When they cannot be read, no plugin is called and only the built-in tools
    // are listed: a plugin's defaults are not its settings (#1080).
    // A plugin that does not list its tools in time is left out (#1685).
    try {
      listings = await toolRegistry.listPluginTools(await loadSavedToolConfigs());
    } catch (configError) {
      logger.warn('[Tools v1] Failed to load user plugin configs; plugin tools left out of the list', {
        userId: user.id,
        error: getErrorMessage(configError),
      });
    }

    // Each plugin's listing is read by itself, to track which plugin each tool
    // comes from: the UI's hierarchy builder drops a plugin tool without one.
    const pluginMetadataMap = new Map<string, { displayName?: string; description?: string; category?: string }>();

    for (const { plugin, pluginName, configured, tools: pluginToolDefs } of listings) {
      if (!configured) {
        continue;
      }

      // Store metadata for later enhancement
      pluginMetadataMap.set(pluginName, {
        displayName: plugin.metadata.displayName,
        description: plugin.metadata.description,
        category: plugin.metadata.category,
      });

      try {
        for (const toolDef of pluginToolDefs) {
          const toolName = toolDef.function.name;

          // Skip internal-only tools
          if (toolName === 'request_full_context' || toolName === 'submit_final_response') {
            continue;
          }

          // Skip if this tool is a built-in (listed or deliberately unlisted)
          if (toolName in BUILT_IN_TOOL_PICKER) {
            continue;
          }

          tools.push({
            id: toolName,
            name: toolDef.function.name.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
            description: toolDef.function.description || 'Plugin-provided tool',
            source: 'plugin',
            category: 'plugin',
            pluginName,
            userInvocable: true,
            ...(includeSchemas && toolDef.function.parameters
              ? { parameters: toolDef.function.parameters as Record<string, unknown> }
              : {}),
          });
        }
      } catch (error) {
        logger.error('[Tools v1] Error getting tools from plugin', {
          pluginName,
          error: getErrorMessage(error),
        });
      }
    }

    // Enhance single-tool plugins with better metadata from plugin registration
    for (const [pluginName, metadata] of pluginMetadataMap) {
      const existingTool = tools.find(t => t.source === 'plugin' && t.id === pluginName);
      if (existingTool) {
        existingTool.name = metadata.displayName || existingTool.name;
        existingTool.description = metadata.description || existingTool.description;
        existingTool.category = metadata.category || existingTool.category;
      }
    }

    // Get tool hierarchy info from plugins that support it
    // This allows grouping tools by subgroup (e.g., MCP server)
    for (const { pluginName, hierarchy } of listings) {
      for (const hierarchyInfo of hierarchy) {
        const tool = tools.find(t => t.id === hierarchyInfo.toolId);
        if (tool) {
          tool.pluginName = pluginName;
          tool.subgroupId = hierarchyInfo.subgroupId;
          tool.subgroupDisplayName = hierarchyInfo.subgroupDisplayName;
        }
      }
    }

    // Availability for context-dependent tools: each built-in names its own
    // requirements in the picker table; plugin tools are always available.
    if (chatContext) {
      for (const tool of tools) {
        const entry = tool.source === 'built-in' ? BUILT_IN_TOOL_PICKER[tool.id] : undefined;
        const availability = entry?.listed ? toolAvailability(entry, chatContext) : { available: true as const };
        tool.available = availability.available;
        if (!availability.available) {
          tool.unavailableReason = availability.unavailableReason;
        }
      }
      logger.debug('[Tools v1] Availability resolved', {
        chatId,
        unavailable: tools.filter((t) => t.available === false).length,
      });
    }

    // Tools the last turn had no room for (#777): switched on, but left out
    // of what the model was offered because its context window is small.
    if (chatId) {
      const cuts = toolRoomRecordsFor(chatId);
      if (cuts.length > 0) {
        for (const tool of tools) {
          const lostBy = cuts
            .filter((cut) => cut.withheld.includes(tool.id))
            .map((cut) => ({ characterName: cut.characterName, modelName: cut.modelName }));
          if (lostBy.length > 0) tool.withheldForRoom = lostBy;
        }
      }
      logger.debug('[Tools v1] Tool-room marks resolved', {
        chatId,
        charactersWithCuts: cuts.length,
        marked: tools.filter((t) => t.withheldForRoom).length,
      });
    }

    return successResponse<ToolListResponse>({
      tools,
      count: tools.length,
    });
  } catch (error) {
    logger.error('[Tools v1] Error listing tools', {}, toError(error));
    return serverError('Failed to list available tools');
  }
});
