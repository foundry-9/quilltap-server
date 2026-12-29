import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { GenerationAttempt } from '@/lib/ui/image-generation/attempts';
import type { GeneratedImageFile } from '@/lib/ui/image-generation/requests';

import { clearBody, mount, settle } from '../../testing/dom';
import { GenerationAttemptLog } from './generation-attempt-log';
import { PICTURES } from './testing';

const STARTED = Date.UTC(2026, 0, 5, 20, 0, 0);

const attempt = (extra: Partial<GenerationAttempt> = {}): GenerationAttempt => ({
  id: 'try-1',
  profileId: 'prof-lens',
  profileName: 'Brass Lens',
  provider: 'OPENAI',
  model: 'img-a',
  prompt: 'A kite',
  count: 1,
  options: {},
  useScene: false,
  startedAt: STARTED,
  status: 'succeeded',
  stage: 'saving',
  stageLabel: 'Saving the pictures',
  stageStartedAt: STARTED,
  ...extra,
});

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GenerationAttemptLog],
  template: `<qt-generation-attempt-log
    [attempts]="attempts()"
    [selectable]="selectable()"
    [selected]="selected()"
    emptyMessage="Nothing yet."
    (selectionToggled)="toggled.push($event)"
    (viewed)="viewed.push($event)"
    (downloaded)="downloaded.push($event)"
  />`,
})
class Host {
  readonly attempts = signal<GenerationAttempt[]>([]);
  readonly selectable = signal(false);
  readonly selected = signal<ReadonlySet<string>>(new Set());
  readonly toggled: string[] = [];
  readonly viewed: GeneratedImageFile[] = [];
  readonly downloaded: GeneratedImageFile[] = [];
}

async function show(attempts: GenerationAttempt[], change: (host: Host) => void = () => {}) {
  const { fixture, element } = mount(Host);
  fixture.componentInstance.attempts.set(attempts);
  change(fixture.componentInstance);
  await settle(fixture);
  return { fixture, element, host: fixture.componentInstance };
}

const words = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();

afterEach(() => {
  vi.useRealTimers();
  clearBody();
});

describe('GenerationAttemptLog', () => {
  it('says so while it is empty', async () => {
    const { element } = await show([]);
    expect(words(element)).toBe('Nothing yet.');
    expect(element.querySelector('ol')).toBeNull();
  });

  it('says how many pictures were lost beside the ones that arrived (L094)', async () => {
    const { element, host, fixture } = await show([attempt({ images: PICTURES, count: 4, failed: 2 })]);
    expect(element.querySelectorAll('img')).toHaveLength(2);
    expect(words(element.querySelector('[role="status"]'))).toBe(
      '2 further pictures were lost on the way from the easel: they arrived blank, or could not be put away.',
    );
    host.attempts.set([attempt({ images: PICTURES })]);
    await settle(fixture);
    expect(element.querySelector('[role="status"]')).toBeNull();
  });

  it('says what was asked, of whom, and with which changed options', async () => {
    const { element } = await show([
      attempt({ useScene: true, count: 3, durationMs: 72_400, options: { quality: 'hd', steps: 4, seed: null, tint: ['a'] } }),
    ]);
    const entry = element.querySelector('ol[aria-label="Attempts"] > li')!;
    expect(entry.className).toContain('qt-card');
    expect(entry.getAttribute('data-status')).toBe('succeeded');
    expect(entry.getAttribute('aria-busy')).toBe('false');
    expect(words(entry)).toContain('OPENAI · img-a · from the scene · 3 pictures');
    expect(words(entry)).toContain('1 min 12 s');
    expect([...entry.querySelectorAll('[aria-label="Options changed for this picture"] .qt-badge')].map(words)).toEqual([
      'quality: hd',
      'steps: 4',
      'seed: (cleared)',
      'tint: ["a"]',
    ]);
  });

  it('counts the time while it runs, and stops when it is done', async () => {
    vi.useFakeTimers({ now: STARTED + 4_000, toFake: ['Date', 'setInterval', 'clearInterval'] });
    const { fixture, element, host } = await show([
      attempt({ status: 'running', stage: 'painting', stageLabel: 'Waiting on the provider', stageStartedAt: STARTED + 1_000 }),
    ]);
    const entry = element.querySelector('li')!;
    expect(entry.getAttribute('aria-busy')).toBe('true');
    expect(words(entry.querySelector('[role="status"]'))).toBe('Waiting on the provider — 3.0 s');
    vi.advanceTimersByTime(2_000);
    await settle(fixture);
    expect(words(entry.querySelector('[role="status"]'))).toBe('Waiting on the provider — 5.0 s');
    expect(vi.getTimerCount()).toBe(1);

    host.attempts.set([attempt({ durationMs: 6_100 })]);
    await settle(fixture);
    expect(entry.querySelector('[role="status"]')).toBeNull();
    expect(words(entry)).toContain('6.1 s');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('tells a failure: where, what, in whose words, and how many were tried', async () => {
    const failure = {
      stage: 'painting' as const,
      kind: 'refused' as const,
      summary: 'The provider declined the picture on moderation grounds.',
      detail: 'Not that.',
      durationMs: 900,
      profilesTried: 2,
    };
    const { fixture, element, host } = await show([attempt({ status: 'failed', error: 'Refused', failure })]);
    const alert = () => [...element.querySelectorAll('[role="alert"] > div')].map(words);
    expect(alert()).toEqual([
      'Failed while waiting on the provider: The provider declined the picture on moderation grounds.',
      'The provider said: Not that.',
      'The Concierge keeps his own record of the refusal.',
      '2 image profiles were tried.',
    ]);

    host.attempts.set([attempt({ status: 'failed', error: 'Refused', failure: { ...failure, kind: 'timeout', detail: undefined, profilesTried: 1 } })]);
    await settle(fixture);
    expect(alert().slice(1)).toEqual(['Refused']);

    host.attempts.set([attempt({ status: 'failed', error: 'The provider answered with no pictures.' })]);
    await settle(fixture);
    expect(alert()).toEqual(['The provider answered with no pictures.']);
  });

  it('says who painted a rerouted picture, and folds away a prompt that was rewritten', async () => {
    const { fixture, element, host } = await show([
      attempt({ sentPrompt: 'A red kite', answeredBy: { profileName: 'Understudy', model: 'img-b' } }),
    ]);
    expect(words(element)).toContain('The Concierge rerouted this one: painted by Understudy (img-b).');
    expect(words(element.querySelector('summary'))).toBe('The prompt as sent');
    expect(words(element.querySelector('details p'))).toBe('A red kite');

    host.attempts.set([attempt({ sentPrompt: 'A red kite', useScene: true })]);
    await settle(fixture);
    expect(words(element.querySelector('summary'))).toBe('The prompt crafted from the scene');

    host.attempts.set([attempt({ prompt: ' A kite ', sentPrompt: 'A kite' })]);
    await settle(fixture);
    expect(element.querySelector('details')).toBeNull();
  });

  it('shows its pictures, to be looked at and downloaded, and to be kept only where they can be', async () => {
    const { fixture, element, host } = await show([
      attempt({ images: [{ ...PICTURES[0], revisedPrompt: 'A kite, revised' }, PICTURES[1]] }),
    ]);
    const images = [...element.querySelectorAll('img')];
    expect(images.map((image) => [image.getAttribute('src'), image.alt])).toEqual([
      ['/api/v1/files/link-1', 'A kite, revised'],
      ['/api/v1/files/link-2', 'A kite'],
    ]);
    element.querySelectorAll<HTMLButtonElement>('[aria-label="View picture"]')[1].click();
    element.querySelectorAll<HTMLButtonElement>('[aria-label="Download picture"]')[0].click();
    expect(host.viewed.map((image) => image.id)).toEqual(['link-2']);
    expect(host.downloaded.map((image) => image.id)).toEqual(['link-1']);
    expect(element.querySelector('[aria-label="Keep this picture"]')).toBeNull();

    host.selectable.set(true);
    host.selected.set(new Set(['link-2']));
    await settle(fixture);
    const ticks = [...element.querySelectorAll<HTMLInputElement>('[aria-label="Keep this picture"]')];
    expect(ticks.map((tick) => tick.checked)).toEqual([false, true]);
    expect(element.querySelectorAll('img')[1].className).toContain('qt-border-primary');
    ticks[0].click();
    expect(host.toggled).toEqual(['link-1']);
  });
});
