import { clearBody, pressMouse, settle } from '../../../testing/dom';
import { button, buttons, dialog, field, text, type } from '../../aurora/spec-harness';
import { DETAIL, editor, openPage, refusal, server, writes } from '../spec-harness';

const PLAIN = { id: 'p1', name: 'Companion', content: 'You keep good company.', isDefault: true };
const SEA = { id: 'p2', name: 'At sea', content: 'You are aboard.', isDefault: false };
const URL = `${DETAIL}/prompts`;

async function show(routes = {}) {
  let prompts = [PLAIN, SEA];
  const bed = await openPage(
    server({}, {
      [`GET ${URL}`]: () => ({ prompts }),
      [`POST ${URL}`]: ({ body }: { body: unknown }) => {
        prompts = [...prompts, { id: 'p3', ...(body as Omit<typeof SEA, 'id'>) }];
        return { prompt: prompts[2] };
      },
      [`PUT ${URL}/p2`]: () => ((prompts = prompts.map((one) => ({ ...one, isDefault: one.id === 'p2' }))), {}),
      [`DELETE ${URL}/p2`]: () => ((prompts = [PLAIN]), {}),
      ...routes,
    }).routes,
    { initialSection: 'prompts' },
  );
  await bed.until(() => expect(text(bed.element)).toContain('At sea'));
  return bed;
}
const openEditor = async (bed: Awaited<ReturnType<typeof show>>) => {
  document.querySelector<HTMLElement>('button[title="Edit"]')!.click();
  await settle(bed.fixture);
};
const isDefault = (name: string) => {
  const heading = [...document.querySelectorAll('h4')].find((one) => text(one) === name);
  return text(heading?.closest('.qt-card')).includes('Default');
};

describe('the system prompts', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('typed work survives a press on the backdrop (#516); an untouched dialog closes', async () => {
    const bed = await show();
    await openEditor(bed);
    pressMouse(document.querySelector('.qt-dialog-overlay')!);
    await bed.until(() => expect(dialog()).toBeNull());
    await openEditor(bed);
    type(field('Name *', dialog()!), 'Companionable');
    await settle(bed.fixture);
    pressMouse(document.querySelector('.qt-dialog-overlay')!);
    await settle(bed.fixture);
    expect(field<HTMLInputElement>('Name *', dialog()!).value).toBe('Companionable');
  });

  it('makes one, and sends every word of it', async () => {
    const bed = await show();
    [...bed.element.querySelectorAll('button')].find((one) => /Add Prompt|Create Prompt/.test(text(one)))!.click();
    await settle(bed.fixture);
    type(field('Name *', dialog()!), 'Formal');
    editor(bed.fixture.debugElement, 'System prompt content').prependText('You bow.');
    await bed.until(() => expect(button('Create', dialog()!).disabled).toBe(false));
    button('Create', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
    expect(writes(bed)).toEqual([
      { asked: `POST ${URL}`, body: { name: 'Formal', content: expect.stringContaining('You bow.'), isDefault: false } },
    ]);
    await bed.until(() => expect(text(bed.element)).toContain('Formal'));
  });

  it('tells a refused save inside the dialog, and keeps the text (#878)', async () => {
    const bed = await show({ [`POST ${URL}`]: () => refusal('The name will not do') });
    button('+ Add Prompt').click();
    await settle(bed.fixture);
    expect(field<HTMLInputElement>('Name *', dialog()!).maxLength).toBe(100);
    type(field('Name *', dialog()!), 'Formal');
    editor(bed.fixture.debugElement, 'System prompt content').prependText('You bow.');
    await bed.until(() => expect(button('Create', dialog()!).disabled).toBe(false));
    button('Create', dialog()!).click();
    await bed.until(() => expect(text(dialog())).toContain('The name will not do'));
    // Told once: the page beneath does not repeat it.
    expect(document.querySelectorAll('.qt-alert-error')).toHaveLength(1);
    expect(field<HTMLInputElement>('Name *', dialog()!).value).toBe('Formal');
    expect(text(dialog())).toContain('You bow.');
    expect(button('Create', dialog()!).disabled).toBe(false);

    // Given up on, the failure goes with the form.
    button('Cancel', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
    expect(document.querySelector('.qt-alert-error')).toBeNull();
    button('+ Add Prompt').click();
    await settle(bed.fixture);
    expect(dialog()).not.toBeNull();
    expect(document.querySelector('.qt-alert-error')).toBeNull();
  });

  it('tells a refused update inside the dialog (#878)', async () => {
    const bed = await show({ [`PUT ${URL}/p1`]: () => refusal('The change will not do') });
    await openEditor(bed);
    type(field('Name *', dialog()!), 'Companionable');
    await settle(bed.fixture);
    button('Update', dialog()!).click();
    await bed.until(() => expect(text(dialog())).toContain('The change will not do'));
    expect(field<HTMLInputElement>('Name *', dialog()!).value).toBe('Companionable');
  });

  it('tells a refused default on the page, and not in a form opened after it (#878)', async () => {
    const bed = await show({ [`PUT ${URL}/p2`]: () => refusal('Not today') });
    document.querySelector<HTMLElement>('button[title="Set as default"]')!.click();
    await bed.until(() => expect(text(bed.element.querySelector('.qt-alert-error'))).toBe('Not today'));
    await openEditor(bed);
    expect(dialog()).not.toBeNull();
    expect(dialog()!.querySelector('.qt-alert-error')).toBeNull();
    button('Cancel', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
    expect(text(bed.element.querySelector('.qt-alert-error'))).toBe('Not today');
  });

  /** Send an update, cancel it while it is on its way, and begin a new prompt. */
  async function cancelMidSave(answer: () => Response) {
    let release!: () => void;
    const held = new Promise<Response>((resolve) => {
      release = () => resolve(answer());
    });
    const bed = await show({ [`PUT ${URL}/p1`]: () => held });
    await openEditor(bed);
    type(field('Name *', dialog()!), 'Companionable');
    await settle(bed.fixture);
    button('Update', dialog()!).click();
    await bed.until(() => expect(writes(bed)).toHaveLength(1));
    button('Cancel', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
    button('+ Add Prompt').click();
    await settle(bed.fixture);
    type(field('Name *', dialog()!), 'Formal');
    release();
    return bed;
  }

  it('tells a cancelled save that fails late on the page, not in the form opened since (#878)', async () => {
    const bed = await cancelMidSave(() => refusal('Too late'));
    await bed.until(() => expect(text(bed.element.querySelector('.qt-alert-error'))).toBe('Too late'));
    expect(dialog()!.querySelector('.qt-alert-error')).toBeNull();
    expect(field<HTMLInputElement>('Name *', dialog()!).value).toBe('Formal');
  });

  it('keeps the form opened since when a cancelled save lands late (#878)', async () => {
    const bed = await cancelMidSave(() => Response.json({ prompt: PLAIN }));
    await bed.until(() => expect(text(bed.element.querySelector('.qt-alert-success'))).toBe('Prompt updated successfully'));
    expect(field<HTMLInputElement>('Name *', dialog()!).value).toBe('Formal');
  });

  it('moves the default at once, and puts it back when refused', async () => {
    let answer!: () => void;
    const held = new Promise<Response>((resolve) => {
      answer = () => resolve(new Response(JSON.stringify({ error: 'Not today' }), { status: 500 }));
    });
    const bed = await show();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (init?.method === 'PUT' ? held : real(url, init)));
    document.querySelector<HTMLElement>('button[title="Set as default"]')!.click();
    await vi.waitFor(() => {
      bed.fixture.detectChanges();
      expect(isDefault('At sea')).toBe(true);
    });
    expect(isDefault('Companion')).toBe(false);
    answer();
    await bed.until(() => expect(isDefault('Companion')).toBe(true));
    expect(isDefault('At sea')).toBe(false);
  });

  it('deletes after asking', async () => {
    const bed = await show();
    button('Delete prompt At sea').click();
    await settle(bed.fixture);
    expect(writes(bed)).toEqual([]);
    buttons('Delete prompt')[0].click();
    await bed.until(() => expect(text(bed.element)).not.toContain('At sea'));
    expect(writes(bed).map(({ asked }) => asked)).toEqual([`DELETE ${URL}/p2`]);
  });
});
