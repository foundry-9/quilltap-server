import { ChangeDetectionStrategy, Component, input, output, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { clearBody, pressKey } from '../../../testing/dom';
import { jsonResponse, type RecordedRequest, type RouteAnswer } from '../../../testing/query-harness';
import { ToastService } from '../../../ui/toast.service';
import { ChatSettingsState } from '../../settings/chat-settings-state';
import { button, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { SPOKEN, blur, choose, control, mountChatCard, sent } from '../card-spec-harness';
import { SETTINGS_CARD_PARTS_MAP } from '../settings-card-parts';
import { CoreWhisperCard } from '../chat/core-whisper-card';
import { AutoLockCard } from './auto-lock-card';
import { AutonomousRoomSchedulesCard } from './autonomous-room-schedules-card';
import { BrahmaConsoleCard } from './brahma-console-card';
import { CalliopeCard } from './calliope-card';
import { CharacterGenerationCard } from './character-generation-card';
import { CharacterLogCard } from './character-log-card';
import { ChatParallelCallsCard } from './chat-parallel-calls-card';
import { DataRetentionCard } from './data-retention-card';
import { DeleteAllDataCard } from './delete-all-data-card';
import { EncryptionPassphraseCard } from './encryption-passphrase-card';
import { GeneralStateCard } from './general-state-card';
import { LlmLogsCard } from './llm-logs-card';
import { RunningHistoryCard } from './running-history-card';
import { TabooCard } from './taboo-card';
import { WebSearchCard } from './web-search-card';

/** Stands for the provider list. */
@Component({
  selector: 'qt-spec-provider-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button type="button" [id]="selectId()" [disabled]="disabled()" (click)="chosen.emit('wire')">{{ value() ?? inheritLabel() }}</button>`,
})
class Piece {
  readonly selectId = input('');
  readonly value = input<string | null>(null);
  readonly inheritLabel = input('');
  readonly disabled = input(false);
  readonly chosen = output<string | null>();
}

const mounted = <T>(component: Type<T>, routes: Record<string, RouteAnswer> = {}) => mountSettings(component, { providers: [SPOKEN, ChatSettingsState], routes });
const said = () => TestBed.inject(ToastService).toasts().map((toast) => toast.message);

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('a numeric dial on an instance setting', () => {
  const URL = '/api/v1/settings/data-retention';
  const days = () => document.querySelector<HTMLInputElement>('input[type="number"]')!;

  it('shows what is stored and saves a changed entry', async () => {
    const { requests, until } = await mounted(DataRetentionCard, {
      [`GET ${URL}`]: { staleChatDays: 45 },
      [`PUT ${URL}`]: ({ body }: RecordedRequest) => body,
    });
    await until(() => expect(days().value).toBe('45'));
    type(days(), '60');
    pressKey('Enter', days());
    blur(days());
    await until(() => expect(said()).toContain('Retention window saved'));
    expect(sent(requests, 'PUT', URL)).toEqual([{ staleChatDays: 60 }]);
  });

  it('L348: says that the saved value was damaged, and takes an entry equal to the one shown', async () => {
    const { element, requests, until } = await mounted(DataRetentionCard, {
      [`GET ${URL}`]: { staleChatDays: 30, damaged: true },
      [`PUT ${URL}`]: ({ body }: RecordedRequest) => body,
    });
    await until(() => expect(days().value).toBe('30'));
    expect(element.textContent).toContain('damaged');
    // Passing through the field is no entry.
    days().dispatchEvent(new Event('focus'));
    blur(days());
    await until(() => expect(days().value).toBe('30'));
    expect(sent(requests, 'PUT', URL)).toEqual([]);
    type(days(), '30');
    blur(days());
    await until(() => expect(said()).toContain('Retention window saved'));
    expect(sent(requests, 'PUT', URL)).toEqual([{ staleChatDays: 30 }]);
    await until(() => expect(element.textContent).not.toContain('damaged'));
  });

  it('says that the setting could not be loaded, and offers no field over the default (S1.P14)', async () => {
    const { element, until } = await mounted(DataRetentionCard, {
      [`GET ${URL}`]: () => jsonResponse({ error: 'Failed to fetch data-retention settings' }, 500),
    });
    await until(() => expect(element.textContent).toContain('Failed to fetch data-retention settings'));
    expect(days()).toBeNull();
  });

  it('sends nothing for an entry equal to a healthy value', async () => {
    const { element, requests, until } = await mounted(DataRetentionCard, { [`GET ${URL}`]: { staleChatDays: 30 } });
    await until(() => expect(days().value).toBe('30'));
    expect(element.textContent).not.toContain('damaged');
    type(days(), '30');
    blur(days());
    await until(() => expect(days().value).toBe('30'));
    expect(sent(requests, 'PUT', URL)).toEqual([]);
  });

  it('puts an entry out of bounds back, and tidies an unchanged one, asking nothing', async () => {
    const { requests, until } = await mounted(DataRetentionCard, { [`GET ${URL}`]: {} });
    await until(() => expect(days().value).toBe('30'));
    type(days(), '0');
    blur(days());
    await until(() => expect(days().value).toBe('30'));
    type(days(), '30.7');
    blur(days());
    await until(() => expect(days().value).toBe('30'));
    expect(sent(requests, 'PUT', URL)).toEqual([]);
  });

  it.each([
    { name: 'the Log’s retention', card: CharacterLogCard, url: '/api/v1/settings/character-log', field: 'retentionDays', label: 'Keep Log lines for' },
    { name: 'the histories’ recent entries', card: RunningHistoryCard, url: '/api/v1/settings/history', field: 'recentEntries', label: 'Show up to' },
  ])('takes a blank for no change, and a typed 0 for 0, where 0 is allowed: $name', async ({ card, url, field, label }) => {
    const { requests, until } = await mounted<unknown>(card, {
      'GET /api/v1/connection-profiles': { profiles: [] },
      [`GET ${url}`]: { [field]: 12 },
      [`PUT ${url}`]: ({ body }: RecordedRequest) => body,
    });
    await until(() => expect(control(label).value).toBe('12'));
    type(control(label), '');
    blur(control(label));
    await until(() => expect(control(label).value).toBe('12'));
    expect(sent(requests, 'PUT', url)).toEqual([]);
    type(control(label), '0');
    blur(control(label));
    await until(() => expect(sent(requests, 'PUT', url)).toEqual([{ [field]: 0 }]));
    await until(() => expect(control(label).value).toBe('0'));
  });

  it('says what the server said, in place and aloud, and goes back', async () => {
    const { element, until } = await mounted(DataRetentionCard, {
      [`GET ${URL}`]: { staleChatDays: 45 },
      [`PUT ${URL}`]: () => jsonResponse({ error: 'The calendar is full.' }, 400),
    });
    await until(() => expect(days().value).toBe('45'));
    type(days(), '60');
    blur(days());
    await until(() => expect(element.textContent).toContain('The calendar is full.'));
    expect(said()).toContain('The calendar is full.');
    await until(() => expect(days().value).toBe('45'));
  });

  it('warns of a queue above one call when the background model is on this machine, and saves all the same', async () => {
    const url = '/api/v1/settings/chat-parallel-calls';
    const { element, requests, until } = await mounted(ChatParallelCallsCard, {
      [`GET ${url}`]: { maxParallelCalls: 1, backgroundRoute: { isLocal: true, profileName: 'Attic', modelName: 'llama' } },
      [`PUT ${url}`]: ({ body }: RecordedRequest) => body,
    });
    await until(() => expect(days().value).toBe('1'));
    expect(element.querySelector('[role="status"]')).toBeNull();
    type(days(), '3');
    await until(() => expect(element.querySelector('[role="status"]')?.textContent ?? '').toContain('“Attic” (llama)'));
    blur(days());
    await until(() => expect(sent(requests, 'PUT', url)).toEqual([{ maxParallelCalls: 3 }]));
  });

  it('says nothing of a queue for a hosted model', async () => {
    const { element, until } = await mounted(ChatParallelCallsCard, {
      'GET /api/v1/settings/chat-parallel-calls': { maxParallelCalls: 4, backgroundRoute: { isLocal: false, modelName: 'far' } },
    });
    await until(() => expect(days().value).toBe('4'));
    expect(element.querySelector('[role="status"]')).toBeNull();
  });

  it('stands on the other cards too', async () => {
    const generation = await mounted(CharacterGenerationCard, { 'GET /api/v1/settings/character-generation': {} });
    await generation.until(() => expect(days()).not.toBeNull());
    clearBody();
    const log = await mounted(CharacterLogCard, { 'GET /api/v1/settings/character-log': {} });
    await log.until(() => expect(log.element.textContent).toContain('Keep Log lines for'));
  });
});

describe('the Taboo card', () => {
  const URL = '/api/v1/settings/taboo';
  const taboo = async (phrases: string[], answer?: (body: { phrases: string[] }) => unknown) => {
    const bed = await mounted(TabooCard, {
      [`GET ${URL}`]: { phrases },
      [`PUT ${URL}`]: ({ body }: RecordedRequest) => (answer ? answer(body as { phrases: string[] }) : body),
    });
    await bed.until(() => expect(control('Forbidden phrase')).toBeTruthy());
    const shown = () => [...bed.element.querySelectorAll('.qt-tag-badge')].map((one) => one.textContent?.trim());
    return { ...bed, shown, puts: () => sent(bed.requests, 'PUT', URL) };
  };

  it('keeps the stored order, and says when nothing is forbidden', async () => {
    expect((await taboo(['b', 'a'])).shown()).toEqual(['b', 'a']);
    clearBody();
    expect((await taboo([])).element.textContent).toContain('Nothing forbidden yet');
  });

  it('adds a trimmed phrase on Enter by sending the whole list, and shows the list the server answers', async () => {
    const { shown, puts, until } = await taboo(['a'], () => ({ phrases: ['a', 'normalised'] }));
    type(control('Forbidden phrase'), '  By gaslight, darkly ');
    pressKey('x', control('Forbidden phrase'));
    expect(puts()).toEqual([]);
    pressKey('Enter', control('Forbidden phrase'));
    await until(() => expect(shown()).toEqual(['a', 'normalised']));
    expect(puts()).toEqual([{ phrases: ['a', 'By gaslight, darkly'] }]);
  });

  it('refuses a repeat in any case, and a blank, without asking', async () => {
    const { puts, until } = await taboo(['Quite so']);
    type(control('Forbidden phrase'), 'quite SO');
    await until(() => expect(button('Add').disabled).toBe(false));
    button('Add').click();
    type(control('Forbidden phrase'), '   ');
    pressKey('Enter', control('Forbidden phrase'));
    expect(puts()).toEqual([]);
  });

  it('pardons one phrase', async () => {
    const { puts, until } = await taboo(['a', 'b']);
    button('Remove "a" from the Taboo list').click();
    await until(() => expect(puts()).toEqual([{ phrases: ['b'] }]));
  });

  it('shows a failure to load, not an empty list', async () => {
    const { element, until } = await mounted(TabooCard, { [`GET ${URL}`]: () => jsonResponse({ error: 'No.' }, 500) });
    await until(() => expect(element.querySelector('.qt-text-destructive')).not.toBeNull());
    expect(element.textContent).not.toContain('Nothing forbidden yet');
  });

  it('says that a damaged list is not in force, and saves it as shown', async () => {
    const { element, requests, until } = await mounted(TabooCard, {
      [`GET ${URL}`]: { phrases: ['a', 'b'], damaged: true },
      [`PUT ${URL}`]: ({ body }: RecordedRequest) => body,
    });
    await until(() => expect(element.textContent).toContain('2 phrases'));
    expect(element.querySelector('[role="status"]')?.textContent ?? '').toContain('no phrase is forbidden');
    expect(element.textContent).not.toContain('Applies to every');
    button('Save as shown', element).click();
    await until(() => expect(sent(requests, 'PUT', URL)).toEqual([{ phrases: ['a', 'b'] }]));
    await until(() => expect(element.querySelector('[role="status"]')).toBeNull());
    expect(element.textContent).toContain('Applies to every');
  });

  it('has no such warning over a healthy list', async () => {
    const { element } = await taboo(['a']);
    expect(element.querySelector('[role="status"]')).toBeNull();
    expect(hasButton('Save as shown', element)).toBe(false);
  });
});

describe('the scheduled rooms', () => {
  const room = (id: string, title: string, runState: string, more: object = {}) => ({ id, title, runState, scheduleCron: '0 9 * * *', runStateMessage: null, runTurnsConsumed: 0, runTokensConsumed: 0, ...more });

  it('call a spent room’s button Start and a paused one’s Resume, and send that (#356)', async () => {
    const { element, requests, until } = await mounted(AutonomousRoomSchedulesCard, {
      'GET /api/v1/system/autonomous-rooms': {
        rooms: [room('spent', 'Spent Room', 'budgetExhausted'), room('napping', 'Napping Room', 'paused'), room('done', 'Gone Room', 'completed', { scheduleCron: null })],
      },
    });
    await until(() => expect(element.textContent).toContain('Spent Room'));
    expect(element.textContent).not.toContain('Gone Room');
    const row = (title: string) => [...element.querySelectorAll<HTMLElement>('.border.rounded')].find((one) => one.textContent?.includes(title))!;
    expect(hasButton('Resume', row('Spent Room'))).toBe(false);
    button('Start', row('Spent Room')).click();
    await until(() => expect(requests.some((one) => one.method === 'POST' && one.url.includes('spent') && one.url.includes('start'))).toBe(true));
    await until(() => expect(button('Resume', row('Napping Room')).disabled).toBe(false));
    button('Resume', row('Napping Room')).click();
    await until(() => expect(requests.some((one) => one.method === 'POST' && one.url.includes('napping') && one.url.includes('resume'))).toBe(true));
  });

  it('say in words why a room stands as it does', async () => {
    const { element, until } = await mounted(AutonomousRoomSchedulesCard, {
      'GET /api/v1/system/autonomous-rooms': {
        rooms: [
          room('failed', 'Failed Room', 'error', { runStateMessage: 'turn_error:The provider returned an empty reply.' }),
          room('spent', 'Spent Room', 'budgetExhausted', { runStateMessage: 'budget:turns' }),
        ],
      },
    });
    await until(() => expect(element.textContent).toContain('A turn went awry: The provider returned an empty reply.'));
    expect(element.textContent).toContain('The run has spoken its allotted number of turns.');
    expect(element.textContent).not.toContain('turn_error');
  });

  it('name each run state in words on the badge (#971)', async () => {
    const words = { idle: 'Idle', running: 'Running', paused: 'Paused', stopped: 'Stopped', budgetExhausted: 'Out of budget', error: 'Error' };
    const { element, until } = await mounted(AutonomousRoomSchedulesCard, {
      'GET /api/v1/system/autonomous-rooms': { rooms: Object.keys(words).map((state) => room(state, 'A Quiet Room', state)) },
    });
    await until(() => expect(element.querySelectorAll('.border.rounded')).toHaveLength(6));
    const badges = [...element.querySelectorAll('.border.rounded')].map((row) => row.querySelector('.qt-badge')?.textContent?.trim());
    expect(badges).toEqual(Object.values(words));
    expect(element.textContent).not.toContain('budgetExhausted');
  });
});

it('a room’s Edit opens the enclave editor, which leaves when it is closed', async () => {
  const { until } = await mounted(AutonomousRoomSchedulesCard, {
    'GET /api/v1/system/autonomous-rooms': {
      rooms: [{ id: 'one', title: 'The night watch', runState: 'idle', scheduleCron: null, runStateMessage: null, runTurnsConsumed: 0, runTokensConsumed: 0 }],
    },
  });
  await until(() => expect(hasButton('Edit')).toBe(true));
  button('Edit').click();
  await until(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Edit Enclave'));
  button('Cancel').click();
  await until(() => expect(document.querySelector('qt-settings-card-part')).toBeNull());
});

describe('deleting everything', () => {
  const summary = {
    characters: 1, chats: 2, projects: 0, tags: 0, files: 0, memories: 0, apiKeys: 0, archiveBundles: 2, archiveBundlesKept: true,
    profiles: { connection: 0, image: 0, embedding: 0 }, templates: { prompt: 0, roleplay: 0 },
  };

  it('counts what would go, asks for the word, and sends what was chosen', async () => {
    const { requests, until } = await mounted(DeleteAllDataCard, {
      'GET /api/v1/system/tools?action=delete-data-preview': { summary },
      'POST /api/v1/system/tools?action=delete-data': { summary },
    });
    button('Delete All Data').click();
    const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await until(() => expect(dialog().textContent).toMatch(/Total Items\s*3/));
    expect(dialog().textContent).not.toContain('Prompt Templates');
    control('Leave the archived-character bundles', dialog()).click();
    button('Continue', dialog()).click();
    await until(() => expect(button('Delete everything', dialog()).disabled).toBe(true));
    type(control('Type DELETE to confirm', dialog()), 'delete');
    await until(() => expect(button('Delete everything', dialog()).disabled).toBe(false));
    button('Delete everything', dialog()).click();
    await until(() => expect(dialog().textContent).toContain('Successfully deleted 3 items'));
    expect(sent(requests, 'POST', '/api/v1/system/tools?action=delete-data')).toEqual([{ confirm: 'DELETE_ALL_MY_DATA', keepArchivedCharacterBundles: false }]);
  });

  it('says before the deletion which database it cannot reach', async () => {
    const warnings = ['The document store database could not be opened.'];
    const { until } = await mounted(DeleteAllDataCard, {
      'GET /api/v1/system/tools?action=delete-data-preview': { summary: { ...summary, warnings } },
    });
    button('Delete All Data').click();
    const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await until(() => expect(dialog().textContent).toMatch(/Total Items\s*3/));
    expect(dialog().querySelector('.qt-alert-warning')?.textContent).toContain(warnings[0]);
  });

  it('says the account is clean only when nothing went wrong', async () => {
    const { until } = await mounted(DeleteAllDataCard, {
      'GET /api/v1/system/tools?action=delete-data-preview': { summary },
      'POST /api/v1/system/tools?action=delete-data': { summary },
    });
    button('Delete All Data').click();
    const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await until(() => expect(button('Continue', dialog()).disabled).toBe(false));
    button('Continue', dialog()).click();
    await until(() => expect(control('Type DELETE to confirm', dialog())).toBeTruthy());
    type(control('Type DELETE to confirm', dialog()), 'delete');
    await until(() => expect(button('Delete everything', dialog()).disabled).toBe(false));
    button('Delete everything', dialog()).click();
    await until(() => expect(dialog().textContent).toContain('Your account is now clean'));
    expect(dialog().textContent).not.toContain('may still be here');
    expect(said()).toContain('All data has been deleted');
  });

  it('tells what went wrong after the deletion', async () => {
    const warnings = ['The built-in stores could not be made.'];
    const { until } = await mounted(DeleteAllDataCard, {
      'GET /api/v1/system/tools?action=delete-data-preview': { summary },
      'POST /api/v1/system/tools?action=delete-data': { summary: { ...summary, warnings } },
    });
    button('Delete All Data').click();
    const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    await until(() => expect(button('Continue', dialog()).disabled).toBe(false));
    button('Continue', dialog()).click();
    await until(() => expect(control('Type DELETE to confirm', dialog())).toBeTruthy());
    type(control('Type DELETE to confirm', dialog()), 'delete');
    await until(() => expect(button('Delete everything', dialog()).disabled).toBe(false));
    button('Delete everything', dialog()).click();
    await until(() => expect(dialog().querySelector('.qt-alert-warning')?.textContent).toContain(warnings[0]));
    expect(dialog().textContent).toContain('Deleted 3 items');
    expect(dialog().textContent).not.toContain('Your account is now clean');
    expect(dialog().textContent).toContain('may still be here');
    expect(said()).not.toContain('All data has been deleted');
  });

  it('says so when the count cannot be had', async () => {
    const { until } = await mounted(DeleteAllDataCard, { 'GET /api/v1/system/tools?action=delete-data-preview': () => jsonResponse({}, 500) });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    button('Delete All Data').click();
    await until(() => expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Failed to load data preview'));
    expect(button('Continue').disabled).toBe(true);
  });
});

describe('the passphrase card', () => {
  const URL = '/api/v1/system/unlock?action=change-passphrase';

  it('wants the two alike, then names each bundle it could not rewrite', async () => {
    const { element, requests, until } = await mounted(EncryptionPassphraseCard, {
      'GET /api/v1/files?category=ARCHIVE': { files: [{}, {}] },
      [`POST ${URL}`]: { success: true, archives: { total: 2, reencrypted: 1, failures: [{ fileId: 'f', filename: 'attic.bundle', reason: 'It is stuck.' }] } },
    });
    await until(() => expect(element.textContent).toContain('Your 2 archived-character bundles are sealed'));
    const field = (name: string) => control(name);
    type(field('New Passphrase'), 'one-made-up-phrase');
    type(field('Confirm New Passphrase'), 'another');
    await until(() => expect(button('Change Passphrase').disabled).toBe(true));
    type(field('Confirm New Passphrase'), 'one-made-up-phrase');
    await until(() => expect(button('Change Passphrase').disabled).toBe(false));
    button('Change Passphrase').click();
    await until(() => expect(element.textContent).toContain('attic.bundle — It is stuck.'));
    expect(sent(requests, 'POST', URL)).toHaveLength(1);
    expect(field('New Passphrase').value).toBe('');
  });

  it('shows the server’s sentence when it refuses', async () => {
    const { element, until } = await mounted(EncryptionPassphraseCard, { [`POST ${URL}`]: () => jsonResponse({ error: 'That is not the phrase.' }, 401) });
    button('Change Passphrase').click();
    await until(() => expect(element.textContent).toContain('That is not the phrase.'));
  });
});

describe('the Auto-Lock card', () => {
  it('has nothing to lock behind without a passphrase', async () => {
    const { element, until } = await mountChatCard(AutoLockCard, {}, { routes: { 'GET /api/v1/system/unlock': { state: 'resolved', hasUserPassphrase: false } } });
    await until(() => expect(element.textContent).toContain('Auto-lock requires a passphrase'));
  });

  it('saves the minutes on leaving the field, and only a whole number of at least one', async () => {
    const { saves, until } = await mountChatCard(
      AutoLockCard,
      { autoLockSettings: { enabled: true, idleMinutes: 15 } },
      { routes: { 'GET /api/v1/system/unlock': { state: 'resolved', hasUserPassphrase: true } } },
    );
    await until(() => expect(control('Lock after').value).toBe('15'));
    type(control('Lock after'), '0');
    blur(control('Lock after'));
    await until(() => expect(control('Lock after').value).toBe('15'));
    expect(saves()).toEqual([]);
    type(control('Lock after'), '40');
    blur(control('Lock after'));
    await until(() => expect(saves()).toEqual([{ autoLockSettings: { idleMinutes: 40 } }]));
  });
});

it.each([
  ['Auto-Lock', AutoLockCard],
  ['Aurora’s Core Whisper', CoreWhisperCard],
] as const)('%s draws no defaults when the chat settings cannot be read (S1.P15)', async (_name, card) => {
  const { element, until } = await mountChatCard(card as Type<unknown>, {}, {
    routes: {
      'GET /api/v1/system/unlock': { state: 'resolved', hasUserPassphrase: true },
      'GET /api/v1/settings/chat': () => jsonResponse({ error: 'The drawer is stuck.' }, 503),
    },
  });
  await until(() => expect(element.textContent).toContain('Failed to load settings'));
  expect(element.querySelectorAll('select, input')).toHaveLength(0);
});

describe('the cards that name an engine', () => {
  const PROFILES = { profiles: [{ id: 'p', name: 'Prim', provider: 'OPENAI', modelName: 'm', isDefault: true }] };

  it('Brahma’s, whose turn budget has no ceiling', async () => {
    const url = '/api/v1/settings/brahma-console';
    const { requests, element, until } = await mounted(BrahmaConsoleCard, {
      'GET /api/v1/connection-profiles': PROFILES,
      [`GET ${url}`]: {},
      [`PUT ${url}`]: ({ body }: RecordedRequest) => body,
    });
    await until(() => expect(element.querySelectorAll('option').length).toBeGreaterThan(1));
    choose(element.querySelector('select')!, 'p');
    await until(() => expect(sent(requests, 'PUT', url)).toHaveLength(1));
    const turns = element.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(turns.hasAttribute('max')).toBe(false);
  });

  it('Calliope’s and the running histories’', async () => {
    const calliope = await mounted(CalliopeCard, { 'GET /api/v1/connection-profiles': PROFILES, 'GET /api/v1/settings/calliope': {} });
    await calliope.until(() => expect(calliope.element.querySelectorAll('option').length).toBeGreaterThan(1));
    clearBody();
    const history = await mounted(RunningHistoryCard, { 'GET /api/v1/connection-profiles': PROFILES, 'GET /api/v1/settings/history': {} });
    await history.until(() => expect(history.element.querySelectorAll('input[type="number"]')).toHaveLength(2));
  });
});

describe('the cards that name an engine, when the setting cannot be read (S1.P14)', () => {
  it.each([
    ['Brahma’s', BrahmaConsoleCard, 'brahma-console'],
    ['Calliope’s', CalliopeCard, 'calliope'],
    ['the running histories’', RunningHistoryCard, 'history'],
  ] as const)('%s offers no engine and no dial, and says why', async (_whose, card, setting) => {
    const { element, until } = await mounted(card as Type<unknown>, {
      'GET /api/v1/connection-profiles': { profiles: [{ id: 'p', name: 'Prim', provider: 'OPENAI', modelName: 'm', isDefault: true }] },
      [`GET /api/v1/settings/${setting}`]: () => jsonResponse({ error: `The ${setting} drawer is stuck.` }, 500),
    });
    await until(() => expect(element.textContent).toContain(`The ${setting} drawer is stuck.`));
    expect(element.querySelectorAll('select, input')).toHaveLength(0);
  });
});

describe('the pieces other folders own', () => {
  const quiet = {
    'GET /api/v1/settings/web-search': { providerName: null, providers: [{ name: 'x', ready: false }] },
  };

  it('draw what is given, and hear its outputs', async () => {
    const url = '/api/v1/settings/web-search';
    const { element, requests, until } = await mountSettings(WebSearchCard, {
      providers: [SPOKEN, { provide: SETTINGS_CARD_PARTS_MAP, useValue: { webSearchProviderSelect: async () => Piece } }],
      routes: { ...quiet, [`PUT ${url}`]: ({ body }: RecordedRequest) => body },
    });
    await until(() => expect(hasButton('Automatic (the first one with a key)', element)).toBe(true));
    expect(element.textContent).toContain('None of the installed providers has an API key yet.');
    button('Automatic (the first one with a key)', element).click();
    await until(() => expect(sent(requests, 'PUT', url)).toEqual([{ providerName: 'wire' }]));
  });

  it('stand under a warning when the search setting is damaged, which saving it as shown clears', async () => {
    const url = '/api/v1/settings/web-search';
    const { element, requests, until } = await mountSettings(WebSearchCard, {
      providers: [SPOKEN, { provide: SETTINGS_CARD_PARTS_MAP, useValue: { webSearchProviderSelect: async () => Piece } }],
      routes: {
        [`GET ${url}`]: { ...quiet[`GET ${url}`], providerName: 'wire', damaged: true },
        [`PUT ${url}`]: ({ body }: RecordedRequest) => body,
      },
    });
    await until(() => expect(element.querySelector('[role="status"]')?.textContent ?? '').toContain('damaged'));
    button('Save as shown', element).click();
    await until(() => expect(sent(requests, 'PUT', url)).toEqual([{ providerName: 'wire' }]));
    await until(() => expect(element.querySelector('[role="status"]')).toBeNull());
  });

  it('are named by the card from the moment they are on the page', async () => {
    const named: string[] = [];
    // Heard before the next tick, so this is the select as it was put there.
    const watch = new MutationObserver(() => {
      const select = document.querySelector('select');
      if (select && named.length === 0) named.push([...select.labels].map((label) => label.textContent?.trim()).join());
    });
    watch.observe(document.body, { childList: true, subtree: true });
    const { until } = await mounted(WebSearchCard, quiet);
    await until(() => expect(document.querySelector('select')).not.toBeNull());
    watch.disconnect();
    expect(named).toEqual(['Web search provider']);
  });

  it('the state editor opens on the general tier, and is forgotten when it closes', async () => {
    const state = await mounted(GeneralStateCard, { 'GET /api/v1/settings/general-state': { state: { season: 'autumn' } } });
    state.element.querySelector('button')!.click();
    await state.until(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('General State'));
    await state.until(() => expect(document.querySelector('textarea')?.value).toContain('"season": "autumn"'));
    button('Close', document.querySelector<HTMLElement>('[role="dialog"]')!).click();
    await state.until(() => expect(document.querySelector('qt-settings-card-part')).toBeNull());
  });

  it('a log opens in its viewer until it is closed', async () => {
    const logs = await mounted(LlmLogsCard, {
      'GET /api/v1/llm-logs?limit=20': { logs: [{ id: 'one', type: 'CHAT_MESSAGE', provider: 'P', modelName: 'm', createdAt: '2026-10-13T10:00:00.000Z', usage: { promptTokens: 1000, completionTokens: 234, totalTokens: 1234 }, durationMs: 2345, request: { messageCount: 1, toolCount: 0, messages: [{ role: 'user', content: 'Good evening.', contentLength: 13 }] }, response: { content: 'And to you.', contentLength: 11 } }] },
    });
    await logs.until(() => expect(logs.element.textContent).toMatch(/1,234 tokens\s*2\.3s/));
    logs.element.querySelector<HTMLElement>('[role="button"]')!.click();
    await logs.until(() => expect(document.querySelector('[data-qt-modal]')?.textContent).toContain('Good evening.'));
    document.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
    await logs.until(() => expect(document.querySelector('qt-settings-card-part')).toBeNull());
  });
});
