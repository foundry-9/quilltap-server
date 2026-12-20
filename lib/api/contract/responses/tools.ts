/**
 * What the tool routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. The handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only.
 */

/** A character whose last turn had no room for a tool, and the model that answered. */
export interface ToolWithheldForRoom {
  characterName: string;
  modelName: string;
}

/** One tool in `GET /api/v1/tools`: a built-in tool from the picker table, or a plugin's. */
export interface AvailableTool {
  id: string;
  name: string;
  description: string;
  source: 'built-in' | 'plugin';
  category?: string;
  pluginName?: string;
  /** Subgroup identifier within the plugin (e.g., MCP server name). */
  subgroupId?: string;
  /** Human-readable subgroup name. */
  subgroupDisplayName?: string;
  /** Whether the tool is available in the chat (only set when `chatId` is given). */
  available?: boolean;
  /** Why the tool is unavailable (only set when `available` is false). */
  unavailableReason?: string;
  /**
   * Characters whose last turn in the chat left this tool out because the
   * model's context window had no room for it (only set when `chatId` is
   * given and there is one). The tool is switched on; the model was not
   * offered it. Held in the server's memory, so a chat with no turn since the
   * server started carries none.
   */
  withheldForRoom?: ToolWithheldForRoom[];
  /** Whether the user can run the tool directly (false for internal-only tools). */
  userInvocable?: boolean;
  /** JSON Schema of the tool's parameters (only with `includeSchemas=true`). */
  parameters?: Record<string, unknown>;
}

/** `GET /api/v1/tools`. */
export interface ToolListResponse {
  tools: AvailableTool[];
  count: number;
}
