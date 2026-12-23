/**
 * Every settings card of lane L23 (5.0 port), opened at rest and read whole:
 * its words, its controls, their names and their states are React's.
 */

import { STAND_IN_PROVIDER, test, type Instance } from '../support/harness';
import { asRecorded, openCard } from './record';

const CARDS: readonly (readonly [id: string, title: string])[] = [
  ['cheap-llm', 'Cheap LLM Settings'],
  ['chat-parallel-calls', 'Parallel Calls in Chats'],
  ['composition-mode', 'Composition Mode'],
  ['composer-spellcheck', 'Composer'],
  ['composer-slash-commands', 'Slash Commands'],
  ['composer-doc-references', 'Document References'],
  ['text-replacements', 'Text Replacement'],
  ['smart-typography', 'Smart Typography'],
  ['auto-scroll', 'Auto-Scroll'],
  ['token-display', 'Token Display'],
  ['time-zone', 'Time Zone'],
  ['thinking-display', 'Thinking / Reasoning'],
  ['context-compression', 'Context Compression'],
  ['memory-cascade', 'Memory Cascade'],
  ['data-retention', 'Data Retention'],
  ['running-history', 'Running Histories'],
  ['character-log', 'The Log'],
  ['memory-extraction-grain', 'Extraction Grain'],
  ['memory-recall', 'Recall Relevance'],
  ['memory-maintenance', 'Maintenance'],
  ['memory-backfill', 'Repair Missing Embeddings'],
  ['memory-regenerate', 'Regenerate Memories'],
  ['conversation-summaries-regenerate', 'Regenerate Conversation Summaries'],
  ['roleplay-templates', 'Roleplay Templates'],
  ['prompts', 'Prompts'],
  ['core-whisper', "Aurora's Core Whisper"],
  ['taboo', 'Taboo'],
  ['character-generation', 'Character Generation'],
  ['story-backgrounds', 'Story Backgrounds'],
  ['wardrobe-images', 'Wardrobe Images'],
  ['default-aesthetics', 'Default Aesthetics'],
  ['image-description', 'Image Description'],
  ['automation', 'Automation'],
  ['custom-tools', 'Custom Tools'],
  ['general-state', 'General State'],
  ['agent-mode', 'Agent Mode'],
  ['answer-confirmation', 'Answer Confirmation'],
  ['brahma-console', 'Brahma Console'],
  ['web-search', 'Web Search Provider'],
  ['autonomous-rooms', 'Autonomous Rooms'],
  ['autonomous-room-schedules', 'Scheduled Autonomous Rooms'],
  ['on-duty', 'On Duty'],
  ['uncensored-desk', 'The Uncensored Desk'],
  ['refusals', 'When a Provider Refuses'],
  ['display', 'Display'],
  ['pre-screening', 'Pre-Screening (Advanced)'],
  ['dynamic-backgrounds', 'Dynamic Backgrounds'],
  ['avatar-settings', 'Avatar Settings'],
  ['calliope', 'Calliope'],
  ['encryption-passphrase', 'Encryption Passphrase'],
  ['auto-lock', 'Auto-Lock'],
  ['delete-all-data', 'Delete All Data'],
  ['llm-logging', 'LLM Logging'],
  ['llm-logs', 'LLM Logs'],
  ['capabilities-report', 'The Almanack (System Report)'],
];

/** Rows for the cards that list something, and the settings that unfold a card's further fields. */
async function furnish(instance: Instance): Promise<void> {
  const save = (body: object) => instance.api('/api/v1/settings/chat', { method: 'PUT', body });
  const { json: saved } = await instance.api<{ cheapLLMSettings: object }>('/api/v1/settings/chat');
  const { json: listed } = await instance.api<{ profiles: { id: string; provider: string }[] }>('/api/v1/connection-profiles');
  const profile = listed?.profiles.find((one) => one.provider === STAND_IN_PROVIDER);
  await save({ dynamicBackgrounds: { enabled: true, allowUncensored: false, refreshMinutes: 3 } });
  await save({ cheapLLMSettings: { ...saved?.cheapLLMSettings, strategy: 'USER_DEFINED', userDefinedProfileId: profile?.id } });
  await instance.api('/api/v1/settings/text-replacements', { method: 'POST', body: { fromText: 'teh', toText: 'the', caseSensitive: false } });
  await instance.api('/api/v1/settings/taboo', { method: 'PUT', body: { phrases: ['that’s not nothing', 'a testament to'] } });
  await instance.api('/api/v1/prompt-templates', {
    method: 'POST',
    body: { name: 'Lighthouse keeper', description: 'A weary one.', content: 'Keep the lamp lit.' },
  });
  await instance.api('/api/v1/roleplay-templates', {
    method: 'POST',
    body: { name: 'Plain prose', description: 'No marks.', systemPrompt: 'Write as in a novel.', narrationDelimiters: '*', delimiters: [] },
  });
}

let furnished: string | null = null;

test.beforeEach(async ({ page, instance }) => {
  if (furnished !== instance.baseUrl) await furnish(instance);
  furnished = instance.baseUrl;
  // How many memories await an embedding depends on how far the first start has got.
  await page.route(
    (url) => url.pathname === '/api/v1/memories' && url.searchParams.get('action') === 'backfill-embeddings',
    (route) => route.fulfill({ json: { progress: { remaining: 21, inFlight: 4 } } }),
  );
});

for (const [id, title] of CARDS) {
  test(`${title} reads as in React`, async ({ page, ui }) => {
    // The provider list is lane L22's; until it is here the Angular card has a sentence in its place.
    test.fail(ui === 'angular' && id === 'web-search', 'not ported yet (L22): the web search provider list');
    await asRecorded(ui, await openCard(page, id, title), id);
  });
}
