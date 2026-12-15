/**
 * The `/api/v1/settings` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { instanceSettingRoute } from '../families/instance-settings';
import { TextReplacementRuleInputSchema, TextReplacementRulePatchSchema } from '@/lib/schemas/text-replacement.types';

export const settings = defineResource({
  name: 'settings',
  houseName: 'The Foundry',
  summary: 'Settings: chat settings, instance-wide settings, general state and text replacement rules',
  routes: {
    '/api/v1/settings/brahma-console': instanceSettingRoute('the instance-wide Brahma Console settings'),
    '/api/v1/settings/calliope': instanceSettingRoute("Calliope's instance-wide settings"),
    '/api/v1/settings/history': instanceSettingRoute("The running history's instance-wide settings"),
    '/api/v1/settings/character-generation': instanceSettingRoute('the parallel-call cap for character generation'),
    '/api/v1/settings/character-log': instanceSettingRoute("how long the characters' Log keeps its lines"),
    '/api/v1/settings/chat': {
      GET: { default: read('Get the chat settings, or the defaults when none are saved (a read never writes)') },
      PUT: { default: write('Update chat settings; unknown keys and retired Concierge keys are a 400') },
    },
    '/api/v1/settings/chat-parallel-calls': instanceSettingRoute('the parallel-call cap for chats'),
    '/api/v1/settings/data-retention': instanceSettingRoute('the stale-chat retention window'),
    '/api/v1/settings/general-state': {
      GET: { default: read('Read the instance-wide general state (the bottom tier of the state cascade)') },
      PUT: { default: write('Replace the instance-wide general state') },
      DELETE: { default: destructive('Reset the instance-wide general state to {}') },
    },
    '/api/v1/settings/taboo': instanceSettingRoute('the instance-wide forbidden-phrase list'),
    '/api/v1/settings/text-replacements': {
      GET: { default: read('List the text replacement rules in order') },
      POST: {
        default: write('Create a text replacement rule; 409 when a rule for the same text and case mode exists', { input: TextReplacementRuleInputSchema }),
        actions: { 'bulk-replace': destructive('Replace the whole list of text replacement rules', { agentOnly: true }) },
      },
    },
    '/api/v1/settings/text-replacements/[id]': {
      PATCH: { default: write('Update a text replacement rule', { input: TextReplacementRulePatchSchema }) },
      DELETE: { default: destructive('Delete a text replacement rule') },
    },
    '/api/v1/settings/web-search': instanceSettingRoute('the instance-wide web search provider choice'),
  },
});
