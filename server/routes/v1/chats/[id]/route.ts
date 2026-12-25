/**
 * Chats API v1 - Individual Chat Endpoint
 *
 * GET /api/v1/chats/[id] - Get a specific chat
 * PUT /api/v1/chats/[id] - Update a chat
 * DELETE /api/v1/chats/[id] - Delete a chat
 * GET /api/v1/chats/[id]?action=export - Export chat (SillyTavern JSONL)
 * GET /api/v1/chats/[id]?action=export-markdown - Export chat as a Markdown transcript
 * GET /api/v1/chats/[id]?action=cost - Get cost breakdown
 * GET /api/v1/chats/[id]?action=get-avatars - Get avatar overrides for chat
 * GET /api/v1/chats/[id]?action=avatar-timeline - Each character's dated avatars in this chat
 * GET /api/v1/chats/[id]?action=disguise-ledger - The chat's disguise ledger, portraits resolved
 * GET /api/v1/chats/[id]?action=get-state - Get chat state (merged with project)
 * GET /api/v1/chats/[id]?action=get-background - Get story background URL
 * GET /api/v1/chats/[id]?action=outfit - Get equipped outfit state
 * GET /api/v1/chats/[id]?action=wardrobe-history&characterId=… - One character's outfit timeline
 * GET /api/v1/chats/[id]?action=inventory - What every cast member carries (the Inventory)
 * PUT /api/v1/chats/[id]?action=set-state - Set chat state
 * DELETE /api/v1/chats/[id]?action=reset-state - Reset chat state to empty
 * DELETE /api/v1/chats/[id]?action=stop-impersonate - Stop impersonating
 * POST /api/v1/chats/[id]?action=regenerate-title - Regenerate chat title
 * POST /api/v1/chats/[id]?action=add-tag - Add tag
 * POST /api/v1/chats/[id]?action=remove-tag - Remove tag
 * POST /api/v1/chats/[id]?action=impersonate - Start impersonating
 * POST /api/v1/chats/[id]?action=set-active-speaker - Set active typing participant
 * POST /api/v1/chats/[id]?action=turn - Turn action (nudge/queue/dequeue)
 * POST /api/v1/chats/[id]?action=open - Open a chat cast but not yet opened (the CLI, a script)
 * POST /api/v1/chats/[id]?action=add-participant - Add participant (`narrate: true` streams the Green Room)
 * POST /api/v1/chats/[id]?action=update-participant - Update participant
 * POST /api/v1/chats/[id]?action=remove-participant - Remove participant
 * POST /api/v1/chats/[id]?action=bulk-reattribute - Re-attribute multiple messages
 * POST /api/v1/chats/[id]?action=set-avatar - Set avatar override for character
 * POST /api/v1/chats/[id]?action=remove-avatar - Remove avatar override
 * POST /api/v1/chats/[id]?action=disguise - Put on / take off / change / refresh a disguise, or let seats in on it
 * POST /api/v1/chats/[id]?action=add-tool-result - Add tool result message
 * POST /api/v1/chats/[id]?action=queue-memories - Queue memory extraction jobs
 * POST /api/v1/chats/[id]?action=reextract-memories - Wipe the chat's extracted memories and rebuild them (refuses first)
 * POST /api/v1/chats/[id]?action=extract-memories-dry-run - Stream NDJSON dry-run of per-turn memory extraction (no persistence)
 * POST /api/v1/chats/[id]?action=recall-replay - Replay per-turn memory recall old-path vs new-path (episodic tuning harness)
 * POST /api/v1/chats/[id]?action=rng - Execute random number generator (dice, coin, bottle)
 * POST /api/v1/chats/[id]?action=toggle-agent-mode - Toggle agent mode for this chat
 * POST /api/v1/chats/[id]?action=reclassify-danger - Reset and re-queue danger classification
 * POST /api/v1/chats/[id]?action=equip - Equip/unequip wardrobe item in a slot
 * POST /api/v1/chats/[id]?action=wardrobe-rollback - Return a character to a recorded outfit
 * POST /api/v1/chats/[id]?action=inventory-equip - Take up Inventory objects or kits for a character
 * POST /api/v1/chats/[id]?action=inventory-unequip - Set them down
 * POST /api/v1/chats/[id]?action=inventory-reset-defaults - Back to the equipped-by-default set
 * POST /api/v1/chats/[id]?action=inventory-give - Hand one of a character's own objects to another seated character
 * POST /api/v1/chats/[id]?action=toggle-avatar-generation - Toggle avatar generation
 * POST /api/v1/chats/[id]?action=regenerate-avatar - Regenerate character avatar
 * POST /api/v1/chats/[id]?action=retry-image-uncensored - Redraw a picture (or the story background) on the Concierge's uncensored desk
 * POST /api/v1/chats/[id]?action=render-conversation - Queue Scriptorium render with full re-embed
 * POST /api/v1/chats/[id]?action=announcement - Post an ad-hoc announcement bubble
 * POST /api/v1/chats/[id]?action=scenario - Change (or clear) the chat's scenario mid-conversation
 * POST /api/v1/chats/[id]?action=save-image - Save any image in the chat's gallery to a photo album
 * GET /api/v1/chats/[id]?action=gallery - List every image in the conversation
 * GET /api/v1/chats/[id]?action=scenario-source - Where the scene came from, and whether its file has changed
 * GET /api/v1/chats/[id]?action=absent-mentions - Absent characters named in the chat: first mention and card
 * GET /api/v1/chats/[id]?action=atlas-mentions - Atlas entries named in the chat (cast view): first mention and card
 * POST /api/v1/chats/[id]?action=send-mail - Post a letter as a player-character (The Post Office)
 * GET /api/v1/chats/[id]?action=mailbox&characterId=… - List a player-character's mailbox letters
 * GET /api/v1/chats/[id]?action=run-tool-choices&tool=…&characterId=…&args=… - The choices Run Tool offers for a built-in tool's parameters
 * PATCH /api/v1/chats/[id]?action=turn - Persist turn state (lastTurnParticipantId)
 */

import { createContextParamsHandler } from '@/lib/api/middleware';
import { handleGet, handlePut, handleDelete, handlePost, handlePatch } from './handlers';

export const GET = createContextParamsHandler<{ id: string }>(
  (req, ctx, { id }) => handleGet(req, ctx, id)
);

export const PUT = createContextParamsHandler<{ id: string }>(
  (req, ctx, { id }) => handlePut(req, ctx, id)
);

export const DELETE = createContextParamsHandler<{ id: string }>(
  (req, ctx, { id }) => handleDelete(req, ctx, id)
);

export const POST = createContextParamsHandler<{ id: string }>(
  (req, ctx, { id }) => handlePost(req, ctx, id)
);

export const PATCH = createContextParamsHandler<{ id: string }>(
  (req, ctx, { id }) => handlePatch(req, ctx, id)
);
