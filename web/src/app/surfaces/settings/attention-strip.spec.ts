import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody } from '../../testing/dom';
import type { RouteAnswer } from '../../testing/query-harness';
import { AttentionStrip, injectAttentionChips } from './attention-strip';
import { ChatSettingsState } from './chat-settings-state';
import { mountSettings } from './spec-harness';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AttentionStrip],
  providers: [ChatSettingsState],
  template: `<qt-attention-strip [chips]="attention.chips()" (selected)="chosen.push($event.id)" />`,
})
class Host {
  readonly attention = injectAttentionChips();
  readonly chosen: string[] = [];
}

async function strip(routes: Record<string, RouteAnswer>) {
  const bed = await mountSettings(Host, { routes });
  await bed.until(() => expect(bed.instance.attention.ready()).toBe(true));
  const chips = () => [...bed.element.querySelectorAll<HTMLAnchorElement>('.qt-settings-attention-chip')];
  return { ...bed, chips };
}

describe('the attention strip', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('draws nothing in a healthy house, and takes no room', async () => {
    const { element } = await strip({});
    expect(element.querySelector('ul')).toBeNull();
    expect(element.querySelector('qt-attention-strip')?.className).toBe('hidden');
  });

  it('lights all five in their order, each linking to its card', async () => {
    const { chips, element, instance } = await strip({
      'GET /api/v1/settings/chat': { conciergeSettings: { enabled: false } },
      'GET /api/v1/connection-profiles': { profiles: [{ id: 'p', name: 'Prim', provider: 'OPENAI', apiKeyId: 'gone' }] },
      'GET /api/v1/providers': { providers: [{ name: 'OPENAI', configRequirements: { requiresApiKey: true } }] },
      'GET /api/v1/memories?action=backfill-embeddings': { progress: { remaining: 3, inFlight: 0 } },
      'GET /api/v1/system/tools?action=tasks-queue': { stats: { failed: 1 } },
      'GET /api/v1/plugins': { plugins: [], errors: [{ plugin: 'x' }] },
    });
    expect(chips().map((chip) => [chip.dataset['condition'], chip.textContent?.trim(), chip.getAttribute('href')])).toEqual([
      ['profile-key', '“Prim” is missing its key or provider', '/settings?section=providers&provider=OPENAI'],
      ['concierge-off-duty', 'The Concierge is off duty', '/settings?section=on-duty'],
      ['memory-backfill', '3 memories await an embedding', '/settings?section=memory-backfill'],
      ['failed-task', '1 background task has failed', '/settings?section=tasks-queue'],
      ['plugin-error', '1 plugin needs attention', '/settings?section=plugins'],
    ]);
    expect(element.querySelector('ul')?.getAttribute('aria-label')).toBe('Settings that need attention');

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    chips()[3]!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(instance.chosen).toEqual(['failed-task']);
  });

  it('is ready though a profile list failed', async () => {
    const { chips } = await strip({ 'GET /api/v1/image-profiles': () => new Response('{}', { status: 500 }) });
    expect(chips()).toHaveLength(0);
  });
});
