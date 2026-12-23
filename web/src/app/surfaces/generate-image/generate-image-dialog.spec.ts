import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import type { ParticipantStatus } from '@/lib/schemas/chat.types';
import type { KeptPictureGroup } from '@/lib/ui/image-generation/requests';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { GenerateImageDialog } from './generate-image-dialog';
import { PICTURE_MODAL, type GeneratorParticipant, type PictureModalView } from './image-generator';
import { PICTURES, studioFetch } from './testing';

// Mirrors `image-generator-session.test.tsx`, `standalone-generate-image-dirty.test.tsx`
// and `standalone-generate-image-seats.test.tsx`.

const seat = (id: string, name: string, controlledBy: 'llm' | 'user', status: ParticipantStatus = 'active'): GeneratorParticipant => ({
  id,
  type: 'CHARACTER',
  controlledBy,
  status,
  character: { id: `c-${id}`, name },
});

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GenerateImageDialog],
  template: `@if (open()) {
    <qt-generate-image-dialog
      chatId="chat-glasshouse"
      [participants]="participants()"
      [impersonatingParticipantIds]="impersonating()"
      (closed)="close()"
      (imagesKept)="kept.push($event)"
    />
  }`,
})
class Host {
  readonly open = signal(true);
  readonly participants = signal<GeneratorParticipant[]>([]);
  readonly impersonating = signal<string[]>([]);
  readonly kept: KeptPictureGroup[][] = [];
  closes = 0;
  protected close(): void {
    this.closes++;
    this.open.set(false);
  }
}

@Component({
  selector: 'qt-test-picture',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button type="button" data-testid="picture" (click)="view().close()">{{ view().src }} {{ view().filename }}</button>`,
})
class Picture {
  readonly view = input.required<PictureModalView>();
}

const GENERATE = 'POST /api/v1/image-profiles/prof-lens generate';
const FAILURE = {
  stage: 'painting',
  kind: 'timeout',
  summary: 'The provider did not answer in time.',
  detail: 'Request timed out.',
  durationMs: 33_000,
  profilesTried: 1,
};

async function show(change: (host: Host) => void = () => {}, answers: Record<string, RouteAnswer> = {}) {
  const served = studioFetch(answers);
  vi.stubGlobal('fetch', served.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: PICTURE_MODAL, useValue: Picture }]);
  const { fixture } = mount(Host);
  change(fixture.componentInstance);
  const until = (check: () => void) =>
    vi.waitFor(async () => {
      await settle(fixture);
      check();
    });
  await until(() => expect(document.querySelector('#pof-quality')).not.toBeNull());
  return { fixture, until, host: fixture.componentInstance, ...served };
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (name: string, root: ParentNode = document) =>
  [...root.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === name)!;
const promptBox = () => dialog().querySelector('textarea')!;

function type(text: string) {
  promptBox().value = text;
  promptBox().dispatchEvent(new Event('input'));
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('GenerateImageDialog as a session', () => {
  it("keeps a failed attempt's record, generates again without closing, and hands over the ticked pictures", async () => {
    let tries = 0;
    const { until, host, asked } = await show(undefined, {
      [GENERATE]: () =>
        tries++ === 0
          ? jsonResponse({ error: 'Request failed', failure: FAILURE }, 504)
          : { data: PICTURES, expandedPrompt: 'Two figures at a lit window', metadata: { profileName: 'Understudy', model: 'img-b' } },
    });
    type('the two of them at the window');
    await until(() => expect(button('Generate Image', dialog()).disabled).toBe(false));
    button('Generate Image', dialog()).click();
    await until(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed while waiting on the provider: The provider did not answer in time.',
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('The provider said: Request timed out.');
    expect(asked(GENERATE)[0].body).toMatchObject({ chatId: 'chat-glasshouse', fileForChat: false });
    expect(asked(GENERATE)[0].body).not.toHaveProperty('useScene');

    // Again, from the scene this time.
    dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await until(() => expect(dialog().textContent).toContain('Your instructions for the scene'));
    expect(promptBox().placeholder).toContain('Say what the picture should show');
    button('Generate Again', dialog()).click();
    await until(() => expect(dialog().querySelectorAll('[aria-label="Keep this picture"]')).toHaveLength(2));
    expect(asked(GENERATE)[1].body).toMatchObject({ useScene: true });
    const entries = [...dialog().querySelectorAll('ol > li')];
    expect(entries.map((entry) => entry.getAttribute('data-status'))).toEqual(['succeeded', 'failed']);
    expect(entries[0].textContent).toContain('The Concierge rerouted this one: painted by Understudy (img-b).');

    expect(button('Attach Chosen').disabled).toBe(true);
    expect(dialog().textContent).toContain('Tick the pictures worth keeping.');
    dialog().querySelectorAll<HTMLInputElement>('[aria-label="Keep this picture"]')[1].click();
    await until(() => expect(dialog().textContent).toContain('1 picture chosen'));
    button('Attach Chosen').click();
    await until(() => expect(host.closes).toBe(1));
    expect(host.kept).toEqual([[{ prompt: 'Two figures at a lit window', images: [PICTURES[1]] }]]);
  });

  it('counts an answer with no pictures as a failure', async () => {
    const { until } = await show(undefined, { [GENERATE]: { data: [] } });
    type('x');
    await until(() => expect(button('Generate Image', dialog()).disabled).toBe(false));
    button('Generate Image', dialog()).click();
    await until(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('The provider answered with no pictures.'));
  });

  it("shows a picture in the viewer, once there is one, and closes it", async () => {
    const { until } = await show(undefined, { [GENERATE]: { data: PICTURES } });
    type('x');
    await until(() => expect(button('Generate Image', dialog()).disabled).toBe(false));
    button('Generate Image', dialog()).click();
    await until(() => expect(dialog().querySelector('[aria-label="View picture"]')).not.toBeNull());
    dialog().querySelector<HTMLButtonElement>('[aria-label="View picture"]')!.click();
    await until(() => expect(document.querySelector('[data-testid="picture"]')?.textContent).toBe('/api/v1/files/link-1 one.webp'));
    document.querySelector<HTMLButtonElement>('[data-testid="picture"]')!.click();
    await until(() => expect(document.querySelector('[data-testid="picture"]')).toBeNull());
  });

  it("the footer's Close closes at once, and keeps nothing", async () => {
    const { until, host } = await show();
    type('typed');
    await until(() => {});
    button('Close').click();
    await until(() => expect(host.closes).toBe(1));
    expect(host.kept).toEqual([]);
  });
});

describe('GenerateImageDialog dirty guard (#682)', () => {
  const ask = () => document.querySelector<HTMLElement>('[role="alertdialog"]');

  it('closes at once with nothing typed but spaces', async () => {
    const { until, host } = await show();
    type('   ');
    await until(() => {});
    pressKey('Escape', dialog());
    await until(() => expect(host.closes).toBe(1));
    expect(ask()).toBeNull();
  });

  it('asks before Escape or the header close throws a typed prompt away', async () => {
    const { until, host } = await show();
    type('A lighthouse at dusk');
    await until(() => {});
    pressKey('Escape', dialog());
    await until(() => expect(ask()).not.toBeNull());
    button('Keep editing').click();
    await until(() => expect(ask()).toBeNull());
    expect(host.closes).toBe(0);
    expect(promptBox().value).toBe('A lighthouse at dusk');

    dialog().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    await until(() => expect(ask()).not.toBeNull());
    button('Discard changes').click();
    await until(() => expect(host.closes).toBe(1));
  });
});

describe('GenerateImageDialog seats (#632)', () => {
  const inserts = () => [...dialog().querySelectorAll('button .opacity-75')].map((line) => line.parentElement?.textContent?.trim());

  it('offers {{me}} and the cast still in the chat, and inserts them', async () => {
    const { until } = await show((host) =>
      host.participants.set([seat('a', 'Mirabel', 'llm'), seat('b', 'Thaddeus', 'llm', 'removed'), seat('s', 'Odile', 'llm', 'silent'), seat('u', 'Pip', 'user')]),
    );
    expect(inserts()).toEqual(['Pip{{me}}', 'Mirabel{{Mirabel}}', 'Odile{{Odile}}']);
    dialog().querySelector<HTMLElement>('button .opacity-75')!.parentElement!.click();
    await until(() => expect(promptBox().value).toBe('{{me}}'));
  });

  it('names no removed user seat on {{me}}, but the impersonated seat the server uses', async () => {
    await show((host) => {
      host.participants.set([seat('u', 'Pip', 'user', 'removed'), seat('a', 'Mirabel', 'llm'), seat('b', 'Odile', 'llm')]);
      host.impersonating.set(['b']);
    });
    expect(inserts()).toEqual(['Odile{{me}}', 'Mirabel{{Mirabel}}']);
  });

  it('shows no {{me}} button when the user has no seat left', async () => {
    await show((host) => host.participants.set([seat('u', 'Pip', 'user', 'removed'), seat('a', 'Mirabel', 'llm')]));
    expect(inserts()).toEqual(['Mirabel{{Mirabel}}']);
  });
});
