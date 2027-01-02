/**
 * What the chat routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. Each handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * The enriched chat and participant shapes below are what
 * `lib/services/chat-enrichment.service.ts` builds for the chat list and the
 * chat detail; they are declared here, once, because they exist to be
 * answered, and the service builds them as these types.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { AutonomousRunState, ConciergeMode, ConciergeModeReason, ConciergeModeSetBy } from '@/lib/schemas/chat.types';
import type { Character } from '@/lib/schemas/types';

// ---------------------------------------------------------------------------
// Enriched characters and participants (the chat list and the chat detail)
// ---------------------------------------------------------------------------

/** Image info for an enriched character. */
export interface EnrichedImage {
  id: string;
  filepath: string;
  url: string | null;
}

/** Character info shared by the summary and detail views. */
export interface EnrichedCharacterBase {
  id: string;
  name: string;
  title: string | null;
  avatarUrl: string | null;
  defaultImageId: string | null;
  defaultImage: EnrichedImage | null;
  talkativeness: number;
}

/** A named system prompt, for the detail view. */
export interface EnrichedCharacterSystemPrompt {
  id: string;
  name: string;
  isDefault: boolean;
}

/** Character info for the list (summary) view: with its tags. */
export interface EnrichedCharacterSummary extends EnrichedCharacterBase {
  tags: string[];
}

/**
 * Character info for the detail view (no tags; used with the full
 * participant). Carries the character's named system prompts so a
 * per-participant override can be chosen from the sidebar.
 */
export interface EnrichedCharacterDetail extends EnrichedCharacterBase {
  systemPrompts: EnrichedCharacterSystemPrompt[];
  /** Archive tombstone timestamp: participant chips badge archived seats. */
  archivedAt: string | null;
  /** How the character's diagrams look in the Salon (vault `diagramStyle`). */
  diagramStyle: Character['diagramStyle'];
}

/** Connection profile info for the detailed participant. */
export interface EnrichedConnectionProfile {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  /** Whether this profile permits tool use: the tool-settings dialog warns when it does not. */
  allowToolUse: boolean;
  apiKey: {
    id: string;
    provider: string;
    label: string;
  } | null;
}

/** Image profile info for the detailed participant. */
export interface EnrichedImageProfile {
  id: string;
  name: string;
  provider: string;
  modelName: string;
}

/** A participant in the list (summary) view. */
export interface EnrichedParticipantSummary {
  id: string;
  type: 'CHARACTER';
  displayOrder: number;
  isActive: boolean;
  status: string;
  removedAt?: string | null;
  character: EnrichedCharacterSummary | null;
}

/** A participant in the detail view. */
export interface EnrichedParticipantDetail {
  id: string;
  type: 'CHARACTER';
  controlledBy: 'llm' | 'user';
  displayOrder: number;
  isActive: boolean;
  status: string;
  removedAt?: string | null;
  character: EnrichedCharacterDetail | null;
  connectionProfile: EnrichedConnectionProfile | null;
  imageProfile: EnrichedImageProfile | null;
  selectedSystemPromptId: string | null;
  /** Ids of the character's subprompts in play for this chat. */
  selectedSubpromptIds: string[];
  /** Per-chat talkativeness override (0.1–1.0). Null/undefined: inherit from the character. */
  talkativeness?: number | null;
  createdAt: string;
  updatedAt: string;
}

/** A tag on an enriched chat. */
export interface EnrichedTag {
  tag: {
    id: string;
    name: string;
  };
}

/** The project of an enriched chat. */
export interface EnrichedProject {
  id: string;
  name: string;
  color: string | null;
}

/** The story background of an enriched chat. */
export interface EnrichedStoryBackground {
  id: string;
  filepath: string;
}

/** An enriched chat for the list view, as the service builds it (before `_allTagIds` is cleaned off). */
export interface EnrichedChatSummary {
  id: string;
  title: string;
  contextSummary: string | null;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
  participants: EnrichedParticipantSummary[];
  tags: EnrichedTag[];
  project: EnrichedProject | null;
  storyBackground: EnrichedStoryBackground | null;
  /**
   * The derived Concierge state (Moderated / Unmoderated / Locked). Lists
   * carry this instead of the stored columns so nothing downstream has to
   * read them (and get it wrong).
   */
  conciergeState: ConciergeMode;
  /** Who put the chat in its state; `null` for Moderated. */
  conciergeSetBy: ConciergeModeSetBy | null;
  /** Why the chat is in its state; `null` for Moderated. */
  conciergeReason: ConciergeModeReason | null;
  /** The classifier's categories, for the mark's tooltip. `[]` when none. */
  dangerCategories: string[];
  chatType: 'salon' | 'help' | 'autonomous' | 'brahma' | 'calliope';
  /** Run state of an autonomous room; null/omitted for other chats. */
  runState?: AutonomousRunState | null;
  /** Scriptorium status, derived from chunk embeddings (`lib/scriptorium/status.ts`). */
  scriptoriumStatus: 'none' | 'rendered' | 'embedded';
  _count: { messages: number; memories: number };
  /** Internal, for the tag filter; cleaned off before the list is answered. */
  _allTagIds: string[];
}

// ---------------------------------------------------------------------------
// GET /api/v1/chats
// ---------------------------------------------------------------------------

/** One row of `GET /api/v1/chats`: the enriched chat, and how far its opening has got. */
export type ChatListRow = Omit<EnrichedChatSummary, '_allTagIds'> & {
  /** `done` unless the chat was cast and its opening has not finished. */
  openingState: 'pending' | 'running' | 'done';
};

/** `GET /api/v1/chats`: newest conversational activity first. */
export interface ChatListResponse {
  chats: ChatListRow[];
}
