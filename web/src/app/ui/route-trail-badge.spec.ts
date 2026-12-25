import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { RouteAttempt } from '@/lib/schemas/chat.types';

import { clearBody, mount, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { RouteTrailBadge } from './route-trail-badge';

/**
 * The call sheet under an assistant avatar: order, marks, and strikes.
 */

const PRIMARY: RouteAttempt = {
  profileId: '00000000-0000-4000-8000-00000000000a',
  profileName: 'OpenAI gpt-5',
  provider: 'openai',
  modelName: 'gpt-5',
  via: 'primary',
  outcome: 'failed',
  trigger: 'network',
  detail: 'Connection error.',
};

const REFUSED: RouteAttempt = {
  profileId: '00000000-0000-4000-8000-00000000000b',
  profileName: 'Anthropic Sonnet',
  provider: 'anthropic',
  modelName: 'claude-sonnet-5',
  via: 'understudy',
  outcome: 'refused',
  trigger: 'moderation-refusal',
  evidence: 'finish-reason',
  detail: 'finish_reason: refusal',
};

const ANSWERED: RouteAttempt = {
  profileId: '00000000-0000-4000-8000-00000000000c',
  profileName: 'DeepSeek',
  provider: 'deepseek',
  modelName: 'deepseek-v4-pro',
  via: 'tier-pick',
  outcome: 'answered',
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouteTrailBadge],
  template: `<qt-route-trail-badge [routeTrail]="trail()" [size]="size()" />`,
})
class Host {
  readonly trail = signal<RouteAttempt[]>([]);
  readonly size = signal<'xs' | 'sm'>('xs');
}

describe('RouteTrailBadge', () => {
  beforeEach(() => {
    // The badge inside each row asks the provider catalogue for an icon; the
    // trail itself is what is under test, so the catalogue is empty and every
    // mark falls through to the abbreviation tile.
    vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/providers': { providers: [] } }).fetchImpl);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
  });

  async function show(trail: RouteAttempt[], size: 'xs' | 'sm' = 'xs') {
    configureQueryTestBed(createTestQueryClient());
    const mounted = mount(Host);
    mounted.fixture.componentInstance.trail.set(trail);
    mounted.fixture.componentInstance.size.set(size);
    await settle(mounted.fixture);
    return mounted;
  }

  const byTitle = (title: string, root: ParentNode) =>
    [...root.querySelectorAll('[title]')].filter((element) => element.getAttribute('title') === title);

  it('lists every profile tried, first asked at the top', async () => {
    const { element } = await show([PRIMARY, REFUSED, ANSWERED]);

    const list = element.querySelector('ul[aria-label="Models tried for this reply"]')!;
    expect(list.className).toBe('flex flex-col items-center gap-0.5');
    const rows = list.querySelectorAll('li');
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('gpt-5');
    expect(rows[1].textContent).toContain('claude-sonnet-5');
    expect(rows[2].textContent).toContain('deepseek-v4-pro');
    expect([...rows].every((row) => row.className === 'inline-flex items-center gap-1')).toBe(true);
  });

  it('strikes through only the rows that did not answer', async () => {
    const { element } = await show([PRIMARY, REFUSED, ANSWERED]);

    const struck = [...element.querySelectorAll('s')];
    expect(struck).toHaveLength(2);
    expect(struck[0].textContent).toContain('gpt-5');
    expect(struck[1].textContent).toContain('claude-sonnet-5');
    expect(struck[0].className).toBe('inline-flex items-center');
  });

  it('marks a self-inflicted failure ❌ and a content refusal 🚫', async () => {
    const { element } = await show([PRIMARY, REFUSED, ANSWERED]);

    const failed = element.querySelector('[aria-label="failed"]')!;
    expect(failed.textContent).toBe('❌');
    expect(failed.getAttribute('role')).toBe('img');
    expect(failed.className).toBe('text-[10px] leading-none');
    expect(element.querySelector('[aria-label="refused on content grounds"]')!.textContent).toBe('🚫');
    expect(element.querySelector('[aria-label="answered"]')).toBeNull();
  });

  it("carries the full explanation as each row's hover text", async () => {
    const { element } = await show([PRIMARY, ANSWERED]);

    expect(
      byTitle('OpenAI gpt-5 · openai: gpt-5 — first on the call sheet; fell over: network (Connection error.)', element),
    ).toHaveLength(1);
    expect(
      byTitle('DeepSeek · deepseek: deepseek-v4-pro — drafted from the company by tier; answered', element),
    ).toHaveLength(1);
  });

  it('renders a one-row trail with no mark and no strike, as the plain badge would', async () => {
    const { element } = await show([ANSWERED]);

    expect(element.querySelectorAll('li')).toHaveLength(1);
    expect(element.querySelector('s')).toBeNull();
    expect(element.textContent).not.toContain('❌');
    expect(element.textContent).not.toContain('🚫');
  });

  it('collapses the same-profile retry into one row that says it answered second time', async () => {
    const retried: RouteAttempt = { ...PRIMARY, via: 'retry', outcome: 'answered', trigger: undefined, detail: undefined };
    const { element } = await show([PRIMARY, retried]);

    expect(element.querySelectorAll('li')).toHaveLength(1);
    expect(element.querySelector('s')).toBeNull();
    expect(
      byTitle('OpenAI gpt-5 · openai: gpt-5 — first on the call sheet; answered on the second try', element),
    ).toHaveLength(1);
  });

  it('renders nothing for an empty trail', async () => {
    const { element } = await show([]);
    expect(element.querySelector('ul')).toBeNull();
    expect(element.querySelector('qt-route-trail-badge')!.children).toHaveLength(0);
  });

  it('passes its size to each row’s badge', async () => {
    const { element } = await show([PRIMARY, ANSWERED], 'sm');
    const badges = element.querySelectorAll('li span.qt-text-secondary');
    expect(badges).toHaveLength(2);
    expect([...badges].every((badge) => badge.classList.contains('text-xs'))).toBe(true);
  });
});
