import { clearBody, pressMouse, settle } from '../../../testing/dom';
import { button, buttons, dialog, field, text, type } from '../../aurora/spec-harness';
import { DETAIL, editor, openPage, server, writes } from '../spec-harness';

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
