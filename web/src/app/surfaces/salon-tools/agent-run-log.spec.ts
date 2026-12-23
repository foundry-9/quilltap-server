import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentRunView } from '@/lib/agent-runs/types';

import { RealtimeService } from '../../data/realtime.service';
import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { AgentRunLog } from './agent-run-log';
import { words } from './testing';

@Component({
  selector: 'qt-run-log-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunLog],
  template: `<qt-agent-run-log [scope]="scope()" [variant]="variant()" />`,
})
class Host {
  readonly scope = signal<string | null>(null);
  readonly variant = signal<'strip' | 'header' | 'inline'>('inline');
}

const run = (over: Partial<AgentRunView> = {}): AgentRunView => ({
  id: 'run-1',
  scope: 'chat 1/odd',
  kind: 'custom-tool-research',
  actor: 'Pascal',
  subject: 'The Meridian Archive',
  startedAt: 1,
  toolCalls: [],
  reasoning: '',
  ...over,
});

let runs: AgentRunView[];
let connected: ReturnType<typeof signal<boolean>>;

async function show(scope: string | null) {
  const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/system/agent-runs?scope=chat%201%2Fodd': () => ({ runs }) });
  vi.stubGlobal('fetch', fetchImpl);
  const client = createTestQueryClient();
  configureQueryTestBed(client, [{ provide: RealtimeService, useValue: { connected } }]);
  const { fixture, element } = mount(Host);
  fixture.componentInstance.scope.set(scope);
  const until = (check: () => void) =>
    vi.waitFor(async () => {
      await settle(fixture);
      check();
    });
  await settle(fixture);
  return { fixture, element, requests, client, until, box: () => element.querySelector<HTMLElement>('section') };
}

beforeEach(() => {
  runs = [run()];
  connected = signal(true) as ReturnType<typeof signal<boolean>>;
});
afterEach(() => {
  clearBody();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the agent-run log', () => {
  it('is nothing while nothing runs, and asks nothing without a scope', async () => {
    runs = [];
    const { requests, box, fixture, until } = await show(null);
    expect(requests).toHaveLength(0);
    fixture.componentInstance.scope.set('chat 1/odd');
    await until(() => expect(requests).toHaveLength(1));
    expect(box()).toBeNull();
  });

  it('says who is at work, a line for each call, and what is being thought', async () => {
    runs = [
      run({
        toolCalls: [
          { name: 'find_documents', arguments: { text: 'the third signature' }, pending: false, success: true },
          { name: 'doc_read_file', arguments: { path: 'Lore/gone.md' }, pending: false, success: false },
          { name: 'run_sql', arguments: { sql: 'SELECT name FROM characters' }, pending: true },
        ],
        reasoning: 'The ledger first.',
      }),
      run({ id: 'run-2', kind: 'carina', actor: 'Inez', subject: null }),
    ];
    const { element, box, until } = await show('chat 1/odd');
    await until(() => expect(box()).not.toBeNull());
    expect([box()!.getAttribute('aria-label'), box()!.tabIndex]).toEqual(['Enquiries under way', 0]);
    expect(words(element)).toContain('Pascal is making enquiries for “The Meridian Archive”…');
    expect(words(element)).toContain('Inez is looking into the matter…');
    const list = element.querySelector('ul')!;
    expect(list.getAttribute('aria-label')).toBe('Pascal’s enquiries');
    expect(words(list)).toContain('Looking for documents about “the third signature”');
    expect(list.querySelector('[title="Came to nothing"]')).not.toBeNull();
  });

  it('is dressed for where it sits', async () => {
    const { box, fixture, until } = await show('chat 1/odd');
    await until(() => expect(box()?.className).toBe('qt-agent-run-log'));
    fixture.componentInstance.variant.set('strip');
    await until(() => expect(box()?.className).toBe('qt-agent-run-log qt-agent-run-log-strip'));
  });

  it('comes into view once, and follows its newest line until the reader scrolls back', async () => {
    const intoView = vi.fn();
    Element.prototype.scrollIntoView = intoView;
    const { box, client, until } = await show('chat 1/odd');
    await until(() => expect(intoView).toHaveBeenCalledWith({ block: 'nearest' }));
    let height = 500;
    Object.defineProperties(box()!, { scrollHeight: { get: () => height }, clientHeight: { value: 100 } });
    const grow = async (reasoning: string) => {
      height += 200;
      runs = [run({ reasoning })];
      await client.invalidateQueries();
    };
    await grow('One.');
    await until(() => expect(box()!.scrollTop).toBe(700));
    box()!.scrollTop = 100;
    box()!.dispatchEvent(new Event('scroll'));
    await grow('One. Two.');
    await until(() => expect(words(box()!)).toContain('Two.'));
    expect(box()!.scrollTop).toBe(100);
    expect(intoView).toHaveBeenCalledTimes(1);
  });

  it('polls only while the socket is down', async () => {
    const { requests, until } = await show('chat 1/odd');
    await until(() => expect(requests).toHaveLength(1));
    connected.set(false);
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(1), { timeout: 3000 });
  });
});
