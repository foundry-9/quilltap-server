import { clearBody } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { button, buttons, dialog, field, text } from '../../aurora/spec-harness';
import { choose } from '../../character/spec-harness';
import { answerConfirmations, show, tick } from '../spec-harness';
import { ChatImportWizard } from './import-wizard';

const IMPORT = 'POST /api/v1/chats?action=import';
const MEMORIES = 'POST /api/v1/chats/chat1?action=queue-memories';

const CHAT = [
  { user_name: 'Ned', character_name: 'Maud', create_date: '2026-01-01' },
  { name: 'Maud', is_user: false, mes: 'Mind the step.', send_date: 1 },
  { name: 'Ned', is_user: true, mes: 'I shall.', send_date: 2 },
  { name: 'Maud', is_user: false, mes: 'Good.', send_date: 3 },
]
  .map((line) => JSON.stringify(line))
  .join('\n');

const MADE = {
  id: 'chat1',
  title: 'Maud',
  participants: [{ type: 'CHARACTER', character: { id: 'c1', name: 'Maud' } }, { type: 'CHARACTER', character: { id: 'n1', name: 'Ned' } }],
  messages: [{ id: '1', role: 'ASSISTANT', content: '' }, { id: '2', role: 'USER', content: '' }, { id: '3', role: 'ASSISTANT', content: '' }],
  _count: { messages: 3 },
  createdEntities: { characters: [{ id: 'n1', name: 'Ned' }] },
};

async function open(routes: object = {}) {
  const bed = await show(ChatImportWizard, {
    routes: { [IMPORT]: MADE, ...routes } as never,
    inputs: {
      characters: [{ id: 'c1', name: 'Maud', title: 'the keeper' }, { id: 'c2', name: 'Orrin' }],
      profiles: [{ id: 'p1', name: 'House model' }, { id: 'p2', name: 'Fine model' }],
    },
    outputs: ['imported', 'closed'],
  });
  const press = async (name: string) => {
    await bed.until(() => expect(button(name).disabled).toBe(false));
    button(name).click();
    await bed.until(() => undefined);
  };
  const give = async (contents: string, name = 'ferry.jsonl') => {
    const event = new Event('drop', { cancelable: true }) as Event & { dataTransfer?: object };
    event.dataTransfer = { files: [new File([contents], name)] };
    document.querySelector('[role=button]')!.dispatchEvent(event);
    await bed.until(() => undefined);
  };
  /** To the mapping of the made-up chat's speakers. */
  const map = async () => {
    await give(CHAT);
    await press('Analyze File');
    await bed.until(() => button('Import Chat'));
  };
  return { ...bed, press, give, map };
}

const words = () => text(dialog());

describe('ChatImportWizard', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('takes a JSON or JSONL file, and refuses another', async () => {
    const bed = await open();
    expect(button('Analyze File').disabled).toBe(true);
    await bed.give('x', 'notes.txt');
    expect(text(document.querySelector('[role=alert]'))).toBe('Please select a JSON or JSONL file');
    await bed.give(CHAT);
    expect(document.querySelector('[role=button]')!.getAttribute('aria-label')).toBe('Chosen file: ferry.jsonl. Press to choose another');
    expect(document.querySelector('[role=alert]')).toBeNull();
  });

  it('says why a file cannot be read', async () => {
    const bed = await open();
    await bed.give('{ broken', 'ferry.json');
    await bed.press('Analyze File');
    await bed.until(() => expect(document.querySelector('[role=alert]')).not.toBeNull());
    expect(button('Analyze File').disabled).toBe(false);
  });

  it('maps each speaker by name where it can, and to a new character where it cannot', async () => {
    const bed = await open();
    await bed.map();
    expect(words()).toContain('Found 3 messages from 2 speaker(s)');
    expect(words()).toContain("This profile will be used for any characters that don't have a specific profile assigned.");
    expect(words()).toContain('User “Ned” (1 message)');
    expect(words()).toContain('Create new character named “Ned”');
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Character for Maud"]')!.value).toBe('c1');
  });

  it('writes nothing before Import Chat, then sends the mapping as it stands', async () => {
    const bed = await open();
    await bed.map();
    expect(bed.requests.filter(({ method }) => method === 'POST')).toEqual([]);
    choose(document.querySelector('select[aria-label="Character for Maud"]')!, 'c2');
    choose(document.querySelector('select[aria-label="Connection profile for Maud"]')!, 'p2');
    choose(field<HTMLSelectElement>('Default Connection Profile'), 'p2');
    tick('Analyze messages for memories').click();
    await bed.press('Import Chat');
    await bed.until(() => expect(words()).toContain('Import Complete! Imported 3 messages, created 1 new character(s)'));
    const body = bed.asked(IMPORT)[0].body as { mappings: object[]; chatData: { messages: unknown[] } };
    expect(body).toMatchObject({ defaultConnectionProfileId: 'p2', triggerTitleGeneration: true, createMemories: true });
    expect(body.chatData.messages).toHaveLength(3);
    expect(body.mappings).toEqual([
      expect.objectContaining({ speakerName: 'Ned', mappingType: 'create_character', entityName: 'Ned', controlledBy: 'user' }),
      expect.objectContaining({ speakerName: 'Maud', mappingType: 'existing_character', entityId: 'c2', entityName: 'Orrin', connectionProfileId: 'p2' }),
    ]);
    await bed.press('Done');
    expect(bed.heard).toEqual([['imported', 'chat1'], ['closed', undefined]]);
  });

  it('will not import with nobody for the model to play', async () => {
    const bed = await open();
    await bed.map();
    for (const row of document.querySelectorAll<HTMLElement>('.qt-bg-muted.border')) tick('Skip', row).click();
    await bed.press('Import Chat');
    expect(text(document.querySelector('[role=alert]'))).toBe('At least one AI-controlled character must be mapped');
    expect(bed.asked(IMPORT)).toHaveLength(0);
  });

  it('comes back to the mapping, as it was, when the server refuses', async () => {
    const bed = await open({ [IMPORT]: () => jsonResponse({ error: 'No room at the inn.' }, 409) });
    await bed.map();
    choose(document.querySelector('select[aria-label="Character for Maud"]')!, 'c2');
    await bed.press('Import Chat');
    await bed.until(() => expect(text(document.querySelector('[role=alert]'))).toBe('No room at the inn.'));
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Character for Maud"]')!.value).toBe('c2');
    expect(bed.toasts()).toEqual(['No room at the inn.']);
  });

  it('keeps the mapping through Back, until another file is chosen (#811)', async () => {
    const bed = await open();
    await bed.map();
    const maud = () => document.querySelector<HTMLSelectElement>('select[aria-label="Character for Maud"]')!;
    choose(maud(), 'c2');
    await bed.press('Back');
    const asked = answerConfirmations(false);
    await bed.press('Cancel');
    await bed.until(() => expect(asked).toHaveBeenCalledTimes(1));
    await bed.press('Analyze File');
    await bed.until(() => expect(maud().value).toBe('c2'));

    await bed.press('Back');
    await bed.map();
    expect(maud().value).toBe('c1');
  });

  it('tells its caller of the chat it made when it is closed by its cross (#811)', async () => {
    const bed = await open();
    await bed.map();
    await bed.press('Import Chat');
    await bed.until(() => button('Done'));
    await bed.press('Close');
    expect(bed.heard).toEqual([['imported', 'chat1'], ['closed', undefined]]);
  });

  it('asks before it closes on a mapping made by hand', async () => {
    const bed = await open();
    await bed.map();
    const asked = answerConfirmations(false);
    choose(document.querySelector('select[aria-label="Character for Maud"]')!, 'c2');
    await bed.press('Close');
    await bed.until(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(bed.heard).toEqual([]);
  });

  it('offers to read the chat for memories, a turn at a time', async () => {
    const bed = await open({ [MEMORIES]: { jobCount: 2 } });
    await bed.map();
    await bed.press('Import Chat');
    await bed.press('Analyze for Memories...');
    const over = () => [...document.querySelectorAll('[data-qt-modal]')].at(-1)!;
    expect(text(over())).toContain('2 turns will be analyzed for every character in the chat (Maud, Ned).');
    await bed.press('Analyze 2 Turns');
    await bed.until(() => expect(bed.toasts()).toContain('Queued 2 turns for memory analysis'));
    expect(bed.heard).toEqual([['imported', 'chat1'], ['closed', undefined]]);
  });

  it('shows what could not be done for a chat that was imported, and offers the memories again', async () => {
    const warning = 'The chat was imported, but its memory analysis could not be queued.';
    const bed = await open({ [IMPORT]: { ...MADE, warning } });
    await bed.map();
    await bed.press('Import Chat');
    await bed.until(() => expect(text(document.querySelector('[role=alert]'))).toBe(warning));
    expect(words()).toContain('Import Complete!');
    expect(buttons('Analyze for Memories...')).toHaveLength(1);
  });

  it('does not offer it when the import queued them already', async () => {
    const bed = await open({ [IMPORT]: { ...MADE, memoryJobCount: 3 } });
    await bed.map();
    await bed.press('Import Chat');
    await bed.until(() => expect(words()).toContain('queued 3 messages for memory analysis'));
    expect(buttons('Analyze for Memories...')).toHaveLength(0);
  });
});
