/**
 * The `/api/v1/chats` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const chats = defineResource({
  name: 'chats',
  routes: {
    '/api/v1/chats': {
      GET: { default: {}, actions: { 'casting-defaults': {} } },
      POST: { default: {}, actions: { import: {} } },
    },
    '/api/v1/chats/[id]': {
      GET: { default: {}, actions: { export: {}, 'export-markdown': {}, 'get-avatars': {}, 'avatar-timeline': {}, 'disguise-ledger': {}, 'get-state': {}, outfit: {}, 'outfit-summary': {}, 'wardrobe-history': {}, inventory: {}, 'photo-albums': {}, informs: {}, 'storyteller-round': {}, 'group-stores': {}, mailbox: {}, 'run-tool-choices': {}, 'accessible-stores': {}, 'get-background': {}, gallery: {}, 'scenario-source': {}, 'absent-mentions': {}, 'atlas-mentions': {}, cost: {} } },
      POST: { actions: { visit: {}, 'regenerate-title': {}, 'rebuild-summary': {}, 'add-tag': {}, 'remove-tag': {}, impersonate: {}, 'set-active-speaker': {}, 'turn-nudge': {}, 'turn-queue': {}, 'turn-dequeue': {}, 'turn-query': {}, 'turn-skip-user': {}, 'stop-turn': {}, 'raise-hand': {}, 'add-participant': {}, 'update-participant': {}, 'remove-participant': {}, 'rebuild-system-prompt': {}, 'bulk-reattribute': {}, 'set-avatar': {}, 'remove-avatar': {}, disguise: {}, 'add-tool-result': {}, 'queue-memories': {}, 'reextract-memories': {}, 'extract-memories-dry-run': {}, 'recall-replay': {}, 'update-tool-settings': {}, rng: {}, 'run-tool': {}, 'toggle-agent-mode': {}, 'regenerate-background': {}, 'retry-image-uncensored': {}, 'reclassify-danger': {}, equip: {}, 'wardrobe-rollback': {}, 'inventory-equip': {}, 'inventory-unequip': {}, 'inventory-reset-defaults': {}, 'inventory-give': {}, 'toggle-avatar-generation': {}, 'regenerate-avatar': {}, 'render-conversation': {}, 'open-documents': {}, 'recent-documents': {}, 'open-document': {}, 'close-document': {}, 'read-document': {}, 'resolve-document': {}, 'write-document': {}, 'rename-document': {}, 'delete-document': {}, announcement: {}, inform: {}, 'cancel-inform': {}, 'announcement-preview': {}, 'impersonation-voice-preview': {}, 'send-mail': {}, 'merge-conversation': {}, open: {}, scenario: {}, 'save-image': {}, 'storyteller-run': {}, 'storyteller-ask': {}, 'storyteller-lie': {} } },
      PUT: { default: {}, actions: { 'set-state': {} } },
      PATCH: { actions: { turn: {} } },
      DELETE: { default: {}, actions: { 'reset-state': {}, 'stop-impersonate': {} } },
    },
    '/api/v1/chats/[id]/autonomous-room': {
      GET: { default: {} },
      POST: { actions: { start: {}, pause: {}, stop: {}, resume: {}, 'update-settings': {} } },
    },
    '/api/v1/chats/[id]/custom-tools': {
      GET: { default: {}, actions: { interventions: {}, presets: {} } },
      POST: { actions: { run: {}, 'intervention-preview': {}, 'intervention-reask': {}, 'intervention-resolve': {} } },
    },
    '/api/v1/chats/[id]/files': {
      GET: { default: {} },
      POST: { default: {}, actions: { 'attach-mount-file': {} } },
    },
    '/api/v1/chats/[id]/messages': {
      POST: { default: {} },
    },
    '/api/v1/chats/[id]/messages/[messageId]': {
      POST: { actions: { 'override-danger-flag': {}, 'resolve-external-turn': {}, 'cancel-external-turn': {}, 'save-image': {}, 'retry-uncensored': {} } },
    },
    '/api/v1/chats/[id]/qtap-target': {
      GET: { default: {} },
    },
  },
});
