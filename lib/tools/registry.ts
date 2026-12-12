/**
 * Tool Registry
 * Manages available tools and provides provider-specific tool definitions.
 * Which format a provider wants is its plugin's `tools.format`
 * (`getToolFormat`, `lib/plugins/provider-registry.ts`).
 */

/**
 * Tool metadata and execution context
 */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: object;
  handler?: (input: unknown, context: ToolContext) => Promise<unknown>;
}

/**
 * Context provided to tool handlers
 */
export interface ToolContext {
  userId: string;
  chatId?: string;
  config: Record<string, unknown>;
}

/**
 * Tool registry for managing available tools
 */
export class ToolRegistry {
  private tools: Map<string, ToolDefinition> = new Map();

  /**
   * Register a tool
   */
  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  /**
   * Get a specific tool by name
   */
  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  /**
   * Get all registered tools
   */
  getAll(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  /**
   * Check if a tool is registered
   */
  has(name: string): boolean {
    return this.tools.has(name);
  }

  /**
   * Convert tools to OpenAI format (function calling)
   */
  toOpenAIFormat() {
    return this.getAll().map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
  }

  /**
   * Convert tools to Anthropic format
   */
  toAnthropicFormat() {
    return this.getAll().map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
  }

  /**
   * Convert tools to Google format (if applicable)
   * Currently uses a similar format to Anthropic
   */
  toGoogleFormat() {
    return this.getAll().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }

  /**
   * Clear all registered tools
   */
  clear(): void {
    this.tools.clear();
  }
}

/**
 * Singleton instance of the tool registry
 */
let toolRegistry: ToolRegistry | null = null;

/**
 * Get the global tool registry instance
 */
export function getToolRegistry(): ToolRegistry {
  if (!toolRegistry) {
    toolRegistry = new ToolRegistry();
  }
  return toolRegistry;
}

/**
 * Reset the tool registry (useful for testing)
 */
export function resetToolRegistry(): void {
  toolRegistry = null;
}
