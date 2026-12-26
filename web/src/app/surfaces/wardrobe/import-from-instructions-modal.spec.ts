import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { ENDED_WITHOUT_REASON_DRAFT_WARNING } from '@/lib/ui/salon/stream-helpers';

import { clearBody, mount, pressKey, pressMouse, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, type RecordedRequest } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { ImportFromInstructionsModal } from './import-from-instructions-modal';
import { button, buttons, field, person, wardrobeFetch } from './wardrobe-fixtures';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImportFromInstructionsModal],
  template: `
    <qt-import-from-instructions-modal
      [container]="{ scope: 'project', id: 'p1' }"
      containerLabel="Project: Blackwood"
      folder="Uniforms"
      (closed)="closed()"
      (imported)="imported()"
    />
  `,
})
class Host {
  readonly closed = vi.fn();
  readonly imported = vi.fn();
}

const profile = (id: string, name: string, more: object) => ({ id, name, provider: 'a', modelName: 'm', isDefault: false, allowToolUse: true, allowWebSearch: true, ...more });
const PROFILES = [
  profile('p-web', 'The Usual', { isDefault: true }),
  profile('p-noweb', 'Homebody', { allowWebSearch: false }),
  profile('p-notools', 'Cheap', { allowToolUse: false, allowWebSearch: false }),
];
const piece = (title: string, types: string[]) => ({ title, description: '', imagePrompt: '', types, appropriateness: 'business' });
const PROPOSAL = {
  items: [piece('Pencil Skirt', ['bottom']), piece('Silk Blouse', ['top'])],
  outfit: { title: 'Board Meeting', description: 'Severe.', appropriateness: 'business' },
  reuse: [{ id: 'blazer', title: 'Navy Blazer', types: ['top'] }],
  notes: 'Built round the blazer already on the rail.',
};
const DONE = { kind: 'agentResult', result: { proposal: PROPOSAL }, provider: 'anthropic', modelName: 'm' };
const stream = (...frames: object[]) =>
  new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''), { status: 200 });

const toasts = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
let server: ReturnType<typeof wardrobeFetch>;
let fixture: ComponentFixture<Host>;
const { click, choose, type } = person(() => fixture);
const designs = () => server.writes().filter(({ url }) => url.includes('design-from-instructions')).map(({ body }) => body);
const creates = () => server.writes().filter(({ url }) => url === '/api/v1/projects/p1/wardrobe').map(({ body }) => body);
const brief = () => field<HTMLTextAreaElement>('What shall Aurora design?');
const review = () => document.querySelector<HTMLElement>('[data-testid="wardrobe-design-review"]');

async function show(runs: Response[] = [], defaults: object = {}, answers: Record<string, unknown> = {}) {
  let made = 0;
  server = wardrobeFetch({
    'GET /api/v1/connection-profiles': { profiles: PROFILES },
    'GET /api/v1/wardrobe?action=design-defaults': { defaultProfileId: 'p-web', webSearchConfigured: true, curlConfigured: true, ...defaults },
    'POST /api/v1/wardrobe?action=design-from-instructions': () => runs.shift(),
    'POST /api/v1/projects/p1/wardrobe': ({ body }: RecordedRequest) => ({ wardrobeItem: { ...(body as object), id: `new-${++made}` } }),
    ...answers,
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  await settle(fixture);
  await settle(fixture);
}
async function design() {
  await type(brief(), 'a business outfit');
  await click(button('Set Aurora to work'));
  await vi.waitFor(() => expect(review()).toBeTruthy());
  await settle(fixture);
}
const modals = () => document.querySelectorAll<HTMLElement>('[data-qt-modal]');
/** A press outside does nothing, and Escape asks; the answer is to keep editing. */
async function expectGuarded() {
  pressMouse(modals()[0].parentElement!);
  await settle(fixture);
  expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
  pressKey('Escape', modals()[0]);
  await vi.waitFor(() => expect(buttons('Discard changes')).toHaveLength(1));
  await click(button('Keep editing'));
  await vi.waitFor(() => expect(modals()).toHaveLength(1));
  expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Import from Instructions', () => {
  it('needs a brief, and a model with tools while anything is to be looked up', async () => {
    await show();
    expect(document.body.textContent).toContain('Will be hung in Project: Blackwood');
    expect(button('Set Aurora to work').disabled).toBe(true);
    await type(brief(), 'a hat');
    expect(button('Set Aurora to work').disabled).toBe(false);
    const model = field<HTMLSelectElement>('Model');
    expect(model.value).toBe('p-web');
    expect([...model.options].map((option) => [option.textContent, option.disabled])).toEqual([
      ['The Usual (Default)', false],
      ['Homebody', false],
      ['Cheap (no tools)', true],
    ]);
    await click(field('Search the stores and records'));
    await click(field('Consult the wider web'));
    expect(model.options[2].disabled).toBe(false);
  });

  it('says what of the web is out of reach, and does not ask for it', async () => {
    await show([stream(DONE)], { webSearchConfigured: false, curlConfigured: false });
    expect(field('Consult the wider web').disabled).toBe(true);
    expect(document.querySelector('[role="status"]')!.textContent).toBeTruthy();
    await design();
    expect(designs()[0]).toMatchObject({ searchWeb: false });
    clearBody();
    await show();
    expect(document.querySelector('[role="status"]')).toBeNull();
    await choose(field<HTMLSelectElement>('Model'), 'p-noweb');
    expect(document.querySelector('[role="status"]')!.textContent).toBeTruthy();
  });

  it('asks for the design, and makes nothing of it until told to', async () => {
    await show([stream(DONE)]);
    await design();
    expect(designs()).toEqual([
      {
        instructions: 'a business outfit',
        searchStores: true,
        searchWeb: true,
        connectionProfileId: 'p-web',
        target: { scope: 'project', id: 'p1' },
      },
    ]);
    expect(review()!.textContent).toContain('Built round the blazer already on the rail.');
    expect(review()!.textContent).toContain('2 pieces designed by anthropic • m.');
    expect(creates()).toEqual([]);
  });

  it('shows her at work, and can be stopped', async () => {
    let write!: (frame: object) => void;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        write = (frame) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
      },
    });
    await show();
    const given = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.includes('design-from-instructions') ? Promise.resolve(new Response(body, { status: 200 })) : given(url, init),
    );
    await type(brief(), 'a hat');
    await click(button('Set Aurora to work'));
    expect(document.body.textContent).toContain('Aurora is designing…');
    write({ kind: 'toolsDetected', names: ['curl'], arguments: [{ url: 'https://museum.example/hats/1912?ref=a' }] });
    await vi.waitFor(() => expect(document.querySelector("[aria-label=\"Aurora's enquiries\"]")?.textContent).toContain('Reading museum.example'));
    write({ kind: 'reasoning', text: 'Brims were wide that year.' });
    await vi.waitFor(() => expect(document.querySelector('qt-thinking-block')?.textContent).toContain('Brims were wide that year.'));
    await click(button('Stop'));
    expect(brief().value).toBe('a hat');
  });

  it('keeps the brief, and says why, when the run fails', async () => {
    await show([stream({ kind: 'error', message: 'The pattern books are shut', errorType: 'provider', details: '' })]);
    await type(brief(), 'a hat');
    await click(button('Set Aurora to work'));
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('The pattern books are shut'));
    await settle(fixture);
    expect(brief().value).toBe('a hat');
  });

  it('revises from the design as it was amended, and only what is ticked', async () => {
    await show([stream(DONE), stream(DONE)]);
    await design();
    await type(field('Item title', review()!), 'Long Skirt');
    await click(field('Import Silk Blouse'));
    await type(field('Revise'), 'longer still');
    await click(button('Revise'));
    await vi.waitFor(() => expect(designs()).toHaveLength(2));
    const second = designs()[1] as { revision: string; priorProposal: { items: { title: string }[]; reuse: unknown[] } };
    expect(second.revision).toBe('longer still');
    expect(second.priorProposal.items.map((item) => item.title)).toEqual(['Long Skirt']);
    expect(JSON.stringify(second.priorProposal)).toContain('blazer');
    await vi.waitFor(() => expect(review()).toBeTruthy());
    await settle(fixture);
    await click(button('Start over'));
    expect(brief().value).toBe('a business outfit');
  });

  it('warns of a design that may be cut short, and keeps the design a cut-off revision replaced (#1112)', async () => {
    const cut = { ...DONE, result: { proposal: { items: [piece('Pencil Sk', ['bottom'])], outfit: null, reuse: [], notes: '' } }, endedWithoutReason: true };
    await show([stream(DONE), stream(cut)]);
    await design();
    expect(toasts.warning).not.toHaveBeenCalled();
    await type(field('Item title', review()!), 'Long Skirt');
    await type(field('Revise'), 'longer still');
    await click(button('Revise'));
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(review()?.textContent).toContain('1 piece designed');
    });
    expect(toasts.warning.mock.calls).toEqual([[ENDED_WITHOUT_REASON_DRAFT_WARNING]]);
    await click(button('Show the previous draft'));
    expect(field('Item title', review()!).value).toBe('Long Skirt');
    expect(review()!.textContent).toContain('2 pieces designed');
    await click(button('Show the revision'));
    expect(field('Item title', review()!).value).toBe('Pencil Sk');
  });

  it('makes the pieces in the wardrobe and folder, and an outfit that borrows what is there', async () => {
    await show([stream(DONE)]);
    await design();
    expect(document.body.textContent).toContain('Already hanging here');
    await click(button('Import 2 Items + Outfit'));
    await vi.waitFor(() => expect(fixture.componentInstance.imported).toHaveBeenCalled());
    expect(creates()).toMatchObject([
      { title: 'Pencil Skirt', folder: 'Uniforms' },
      { title: 'Silk Blouse', folder: 'Uniforms' },
      { title: 'Board Meeting', folder: 'Uniforms', componentItemIds: expect.arrayContaining(['new-1', 'new-2', 'blazer']) },
    ]);
    expect(toasts.success.mock.calls.flat()).toEqual([
      '2 pieces stitched to Aurora’s design',
      'Outfit “Board Meeting” assembled from 3 pieces',
    ]);
  });

  it('bundles one new piece with one borrowed, and never a single piece', async () => {
    await show([stream(DONE)]);
    await design();
    await click(field('Import Silk Blouse'));
    expect(buttons('Import 1 Item + Outfit')).toHaveLength(1);
    await click(field('Navy Blazer'));
    expect(buttons('Import 1 Item')).toHaveLength(1);
  });

  it('keeps the design when not one piece could be made', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await show([stream(DONE)], {}, { 'POST /api/v1/projects/p1/wardrobe': () => new Response('{"error":"full"}', { status: 500 }) });
    await design();
    await click(button('Import 2 Items + Outfit'));
    await vi.waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith('Not one piece could be stitched. The design is still here; do try again.'),
    );
    expect(review()).toBeTruthy();
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
  });

  it('closes on Escape while untouched, and asks once there is a brief or a design to lose (#970)', async () => {
    await show([stream(DONE)]);
    pressKey('Escape', modals()[0]);
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
    fixture.componentInstance.closed.mockClear();

    await type(brief(), 'a hat');
    await expectGuarded();
    expect(brief().value).toBe('a hat');

    await design();
    await expectGuarded();
    expect(review()).toBeTruthy();
    pressKey('Escape', modals()[0]);
    await vi.waitFor(() => expect(buttons('Discard changes')).toHaveLength(1));
    await click(button('Discard changes'));
    await vi.waitFor(() => expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1));
  });
});
