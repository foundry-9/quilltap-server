/**
 * Moderation provider plugin types: a plugin that classifies content for the
 * Concierge. A module provides it as its `moderationPlugin` export, so a
 * provider plugin may carry one beside its `plugin`.
 *
 * @module @quilltap/plugin-sdk/contract/moderation-provider
 */

// ============================================================================
// METADATA
// ============================================================================

/**
 * Moderation provider metadata for UI display and identification
 */
export interface ModerationProviderMetadata {
  /** Internal identifier for the moderation provider (e.g., 'OPENAI') */
  providerName: string;

  /** Human-readable display name for UI (e.g., 'OpenAI Moderation') */
  displayName: string;

  /** Short description of the moderation provider */
  description: string;

  /** Short abbreviation for icon display (e.g., 'OAI') */
  abbreviation: string;
}

// ============================================================================
// CONFIGURATION
// ============================================================================

/**
 * Configuration requirements for the moderation provider
 */
export interface ModerationProviderConfigRequirements {
  /** Whether this moderation provider requires an API key */
  requiresApiKey: boolean;

  /** Label text for API key input field */
  apiKeyLabel?: string;

  /** Whether this moderation provider requires a custom base URL */
  requiresBaseUrl: boolean;

  /** Default value for base URL (if applicable) */
  baseUrlDefault?: string;

  /**
   * Whether a call to this provider costs nothing (OpenAI's moderation
   * endpoint, for one). The host tries free providers before the others, so
   * a billed endpoint is used only when no free one has a key. Absent is
   * read as billed.
   */
  isFree?: boolean;
}

// ============================================================================
// MODERATION RESULTS
// ============================================================================

/**
 * One category of a moderation result
 */
export interface ModerationCategoryResult {
  /** Category name as returned by the provider (e.g., 'sexual', 'violence', 'hate') */
  category: string;

  /** Whether this specific category was flagged */
  flagged: boolean;

  /** Confidence score for this category (0-1) */
  score: number;
}

/**
 * A moderation result
 */
export interface ModerationResult {
  /** Whether the content was flagged by the moderation provider */
  flagged: boolean;

  /** Per-category breakdown with provider-specific category names */
  categories: ModerationCategoryResult[];
}

// ============================================================================
// MODERATION PROVIDER PLUGIN
// ============================================================================

/**
 * Moderation provider plugin interface, exported as `moderationPlugin`.
 */
export interface ModerationProviderPlugin {
  /** Moderation provider metadata for UI display and identification */
  metadata: ModerationProviderMetadata;

  /** Configuration requirements for this moderation provider */
  config: ModerationProviderConfigRequirements;

  /**
   * Classify content for moderation
   *
   * @param content The text content to classify
   * @param apiKey The API key for authentication
   * @param baseUrl Optional base URL for the moderation API
   * @returns Promise resolving to moderation result with flagged status and categories
   */
  moderate: (
    content: string,
    apiKey: string,
    baseUrl?: string
  ) => Promise<ModerationResult>;

  /**
   * Validate an API key for this moderation provider (optional)
   *
   * @param apiKey The API key to validate
   * @param baseUrl Optional base URL for the moderation API
   * @returns Promise resolving to true if valid, false otherwise
   */
  validateApiKey?: (apiKey: string, baseUrl?: string) => Promise<boolean>;

  /**
   * Release what the plugin holds (optional). Called when this export leaves
   * the host's registries: the plugin is switched off, uninstalled or
   * replaced by an upgrade.
   */
  dispose?: () => Promise<void>;
}

/**
 * Standard export type for moderation provider plugins
 */
export interface ModerationProviderPluginExport {
  /** The moderation provider plugin instance */
  moderationPlugin: ModerationProviderPlugin;
}
