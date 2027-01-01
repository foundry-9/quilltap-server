import type { Type } from '@angular/core';

import { clearBody } from '../../../testing/dom';
import { type } from '../../settings/spec-harness';
import { blur, choose, control, mountChatCard } from '../card-spec-harness';
import { AgentModeCard } from './agent-mode-card';
import { AnswerConfirmationCard } from './answer-confirmation-card';
import { AutoScrollCard } from './auto-scroll-card';
import { AutomationCard } from './automation-card';
import { AutonomousRoomsCard } from './autonomous-rooms-card';
import { AvatarSettingsCard } from './avatar-settings-card';
import { CheapLlmCard } from './cheap-llm-card';
import { ComposerCard } from './composer-card';
import { CompositionModeCard } from './composition-mode-card';
import { CoreWhisperCard } from './core-whisper-card';
import { CustomToolsCard } from './custom-tools-card';
import { DocReferencesCard } from './doc-references-card';
import { ImageDescriptionCard } from './image-description-card';
import { MemoryCascadeCard } from './memory-cascade-card';
import { SlashCommandsCard } from './slash-commands-card';
import { StoryBackgroundsCard } from './story-backgrounds-card';
import { ThinkingDisplayCard } from './thinking-display-card';
import { TokenDisplayCard } from './token-display-card';
import { WardrobeImagesCard } from './wardrobe-images-card';

type Case = [name: string, card: Type<unknown>, row: Record<string, unknown>, act: () => void, saved: Record<string, unknown>];

const press = (label: string) => () => control(label).click();
const pick = (label: string, value: string) => () => choose(control<HTMLSelectElement>(label), value);

/** One change on each card, and what it sends: the field that changed, and nothing of the object around it (S2.P25, L366). */
const CASES: Case[] = [
  ['Slash Commands', SlashCommandsCard, { composerSlashCommands: true }, press('Slash commands'), { composerSlashCommands: false }],
  ['Document References, on when unset', DocReferencesCard, {}, press('Document references'), { composerDocReferences: false }],
  ['Auto-Scroll', AutoScrollCard, { autoScrollOnResponseComplete: true }, press('Chase each reply to its end'), { autoScrollOnResponseComplete: false }],
  ['Composer: spelling', ComposerCard, { composerSpellcheck: true }, press('Spellcheck in the composer'), { composerSpellcheck: false }],
  ['Composer: emoji', ComposerCard, { composerEmoji: true }, press('Emoji shortcuts'), { composerEmoji: false }],
  ['Composer: symbols', ComposerCard, { composerUnicode: true }, press('Symbol shortcuts'), { composerUnicode: false }],
  ['Composition Mode', CompositionModeCard, { compositionModeDefault: false }, () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(), { compositionModeDefault: true }],
  ['Custom Tools', CustomToolsCard, { customTools: true }, press('Custom tools'), { customTools: false }],
  ['Agent Mode: the turns', AgentModeCard, { agentModeSettings: { maxTurns: 10, defaultEnabled: true } }, pick('Maximum Agent Turns', '5'), { agentModeSettings: { maxTurns: 5 } }],
  ['Answer Confirmation', AnswerConfirmationCard, {}, press('Confirm looked-up answers by default'), { answerConfirmationSettings: { enabled: true } }],
  ['Image Description', ImageDescriptionCard, {}, pick('Primary image description profile', 'prim'), { imageDescriptionProfileId: 'prim' }],
  ['Image Description, chosen by itself', ImageDescriptionCard, { imageDescriptionProfileId: 'prim' }, pick('Primary image description profile', ''), { imageDescriptionProfileId: null }],
  ['Memory Cascade', MemoryCascadeCard, { memoryCascadePreferences: { onMessageDelete: 'ASK_EVERY_TIME', onSwipeRegenerate: 'DELETE_MEMORIES' } }, pick('When deleting a message:', 'KEEP_MEMORIES'), { memoryCascadePreferences: { onMessageDelete: 'KEEP_MEMORIES', onMessageDeleteCoversTurn: false } }],
  ['Memory Cascade: a swipe, covering the whole turn', MemoryCascadeCard, {}, pick('When regenerating a response (swipe):', 'REGENERATE_MEMORIES'), { memoryCascadePreferences: { onSwipeRegenerate: 'REGENERATE_MEMORIES', onSwipeRegenerateCoversTurn: true } }],
  ['Cheap LLM: the Green Room', CheapLlmCard, { cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true } }, pick('Green Room Wardrobe Model (Optional)', 'spare'), { cheapLLMSettings: { outfitSelectionProfileId: 'spare' } }],
  ['Autonomous Rooms', AutonomousRoomsCard, { autonomousRoomSettings: { visibilityDefault: 'household', destructiveToolPolicy: 'always_refuse' } }, () => choose(document.querySelectorAll('select')[0]!, 'open'), { autonomousRoomSettings: { visibilityDefault: 'open' } }],
];

describe('one change on a chat card', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it.each(CASES)('%s', async (_name, card, row, act, saved) => {
    const { saves, until } = await mountChatCard(card, row);
    await until(() => expect(document.querySelector('input, select')).not.toBeNull());
    act();
    await until(() => expect(saves()).toEqual([saved]));
  });

  it('is put back when the server refuses it, though the browser has moved the control', async () => {
    const { saves, until } = await mountChatCard(SlashCommandsCard, { composerSlashCommands: true }, { refuse: 'Not today.' });
    await until(() => expect(control('Slash commands').checked).toBe(true));
    control('Slash commands').click();
    await until(() => expect(saves()).toHaveLength(1));
    await until(() => expect(control('Slash commands').checked).toBe(true));
  });
});

describe('the chat cards', () => {
  afterEach(() => {
    clearBody();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each([[false, true], [true, false]])('say whether a saved choice will be asked about once more (covers the turn: %s)', async (covers, said) => {
    const { element, until } = await mountChatCard(MemoryCascadeCard, {
      memoryCascadePreferences: { onMessageDelete: 'DELETE_MEMORIES', onMessageDeleteCoversTurn: covers, onSwipeRegenerate: 'DELETE_MEMORIES', onSwipeRegenerateCoversTurn: true },
    });
    await until(() => expect(control<HTMLSelectElement>('When deleting a message:').value).toBe('DELETE_MEMORIES'));
    // For a swipe the two that remove are one.
    expect(control<HTMLSelectElement>('When regenerating a response (swipe):').value).toBe('REGENERATE_MEMORIES');
    expect(element.textContent).toContain('every memory of the whole turn goes');
    expect(element.textContent!.includes('you will be asked once more')).toBe(said);
  });

  it('keep the token switches apart', async () => {
    const { saves, until } = await mountChatCard(TokenDisplayCard, { tokenDisplaySettings: { showPerMessageTokens: true, showPerMessageCost: false } });
    await until(() => expect(control('Show Token Count on Messages').checked).toBe(true));
    control('Show Chat Token Totals').click();
    await until(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toEqual({ tokenDisplaySettings: { showChatTotals: true } });
    await until(() => expect(control('Show Chat Token Totals').checked).toBe(true));
    expect(control('Show Token Count on Messages').checked).toBe(true);
  });

  it('offer only the token switches that change something', async () => {
    const { element, until } = await mountChatCard(TokenDisplayCard, {});
    await until(() => expect(element.querySelectorAll('input[type="checkbox"]')).toHaveLength(3));
    expect(element.textContent).not.toContain('System Events');
  });

  it('save whether thinking is shown, and nothing else', async () => {
    const { saves, until } = await mountChatCard(ThinkingDisplayCard, {});
    await until(() => expect(document.querySelectorAll('input')).toHaveLength(2));
    const first = document.querySelectorAll('input')[0]!;
    const was = first.checked;
    first.click();
    await until(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toEqual({ thinkingDisplay: { defaultVisible: !was } });
  });

  it('save each of the Automation switches under its own key', async () => {
    const { saves, until, element } = await mountChatCard(AutomationCard, {});
    await until(() => expect(element.querySelectorAll('input').length).toBeGreaterThan(1));
    for (const [index] of [...element.querySelectorAll('input')].entries()) {
      await until(() => expect(element.querySelectorAll('input')[index]!.disabled).toBe(false));
      element.querySelectorAll('input')[index]!.click();
      await until(() => expect(saves()).toHaveLength(index + 1));
    }
    expect(saves().map((body) => Object.keys(body as object)[0])).toEqual(['autoDetectRng', 'customToolTriggers', 'customToolIntervention']);
  });

  it('choose how an impersonated line is voiced: Never until it is set, and only the choice is sent', async () => {
    const { saves, until, element } = await mountChatCard(ComposerCard, {});
    const radios = () => [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    await until(() => expect(radios()).toHaveLength(3));
    expect(radios().map((one) => one.checked)).toEqual([true, false, false]);
    expect(element.textContent).toContain('Impersonate');
    radios()[1]!.click();
    await until(() => expect(saves()).toEqual([{ impersonationVoiceMode: 'ask' }]));
    await until(() => expect(radios().map((one) => one.checked)).toEqual([false, true, false]));
  });

  it('keep the touch Return choice in this browser, not on the server', async () => {
    const { saves, until, element } = await mountChatCard(CompositionModeCard, {});
    const touch = () => element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!;
    await until(() => expect(touch().checked).toBe(true));
    touch().click();
    await until(() => expect(touch().checked).toBe(false));
    expect(Object.values({ ...localStorage })).toContain('send');
    expect(saves()).toEqual([]);
  });

  it('offer a profile list only for the "your own choice" strategy', async () => {
    const { until, saves, element } = await mountChatCard(CheapLlmCard, { cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true } });
    await until(() => expect(element.querySelectorAll('input[type="radio"]').length).toBeGreaterThan(1));
    expect(element.textContent).not.toContain('Select Cheap LLM Profile');
    element.querySelector<HTMLInputElement>('input[type="radio"][value="USER_DEFINED"], input[type="radio"]')!.click();
    await until(() => expect(saves()).toHaveLength(1));
    expect(element.textContent).toContain('Select Cheap LLM Profile');
  });

  it('list the image profiles for the wardrobe, mark the uncensored, and save null for the default', async () => {
    const { saves, until } = await mountChatCard(WardrobeImagesCard, { wardrobeImageSettings: { imageProfileId: 'daub', generateFromTools: false } });
    const select = () => control<HTMLSelectElement>('Wardrobe Artist');
    await until(() => expect(select().value).toBe('daub'));
    const options = [...select().options].map((one) => one.textContent?.trim());
    expect(options).toHaveLength(3);
    expect(options[2]).toMatch(/Daub.*uncensored/i);
    choose(select(), '');
    await until(() => expect(saves()).toEqual([{ wardrobeImageSettings: { imageProfileId: null } }]));
  });

  it('say so when there is no image profile to draw with', async () => {
    const { until, element } = await mountChatCard(WardrobeImagesCard, {}, { routes: { 'GET /api/v1/image-profiles': { profiles: [] } } });
    await until(() => expect(element.textContent).toMatch(/No image profiles/i));
  });

  it('unfold the story background profile only while the pictures are on', async () => {
    const { until, saves, element } = await mountChatCard(StoryBackgroundsCard, { storyBackgroundsSettings: { enabled: true, defaultImageProfileId: null } });
    await until(() => expect(control<HTMLSelectElement>('Image Generation Profile').options).toHaveLength(3));
    choose(control<HTMLSelectElement>('Image Generation Profile'), 'brush');
    await until(() => expect(saves()).toEqual([{ storyBackgroundsSettings: { defaultImageProfileId: 'brush' } }]));
    expect(element.textContent).toContain('How Story Backgrounds Work');
  });

  it('save the avatar shape and place apart', async () => {
    const { saves, until, element } = await mountChatCard(AvatarSettingsCard, { avatarDisplayMode: 'ALWAYS', avatarDisplayStyle: 'CIRCULAR' });
    await until(() => expect(element.querySelectorAll('input[type="radio"]:checked')).toHaveLength(2));
    const other = () => [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((one) => !one.checked);
    other().at(-1)!.click();
    await until(() => expect(saves()).toHaveLength(1));
    expect(Object.keys(saves()[0] as object)).toEqual(['avatarDisplayStyle']);
  });

  it('send the one Core whisper setting that changed', async () => {
    const { saves, until } = await mountChatCard(CoreWhisperCard, {});
    await until(() => expect(control("Enable Aurora's Core whisper").checked).toBe(true));
    control("Enable Aurora's Core whisper").click();
    await until(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toEqual({ coreWhisper: { enabled: false } });
  });

  it('put a nonsense room budget back, and save a sound one on blur', async () => {
    const { saves, until } = await mountChatCard(AutonomousRoomsCard, { autonomousRoomSettings: { dailyTokenBudget: 5000 } });
    const budget = () => control('Daily token budget');
    await until(() => expect(budget().value).toBe('5000'));
    type(budget(), '-3');
    blur(budget());
    await until(() => expect(budget().value).toBe('5000'));
    expect(saves()).toEqual([]);
    type(budget(), '9000');
    blur(budget());
    await until(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toMatchObject({ autonomousRoomSettings: { dailyTokenBudget: 9000 } });
  });

  it('reads a budget and hours written with separators', async () => {
    const { saves, until } = await mountChatCard(AutonomousRoomsCard, { autonomousRoomSettings: { dailyTokenBudget: 5000 } });
    await until(() => expect(control('Daily token budget').value).toBe('5000'));
    type(control('Daily token budget'), '1,000,000');
    blur(control('Daily token budget'));
    await until(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toMatchObject({ autonomousRoomSettings: { dailyTokenBudget: 1_000_000 } });
    await until(() => expect(control('Freshness window in hours').disabled).toBe(false));
    type(control('Freshness window in hours'), '1,200');
    blur(control('Freshness window in hours'));
    await until(() => expect(saves()).toHaveLength(2));
    expect(saves()[1]).toMatchObject({ autonomousRoomSettings: { defaultFreshnessWindowMs: 1200 * 3_600_000 } });
  });

  it.each([
    ['Daily token budget', '100k', '5000'],
    ['Freshness window in hours', '6 hours', '12'],
  ])('refuses %s of %s, saying so, and saves none of its digits', async (label, typed, stands) => {
    const { saves, until } = await mountChatCard(AutonomousRoomsCard, { autonomousRoomSettings: { dailyTokenBudget: 5000 } });
    await until(() => expect(control(label).value).toBe(stands));
    type(control(label), typed);
    blur(control(label));
    await until(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('whole number'));
    expect(control(label).value).toBe(stands);
    expect(saves()).toEqual([]);
  });
});
