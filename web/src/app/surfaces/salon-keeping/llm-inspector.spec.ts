import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { LLMLog } from '@/lib/schemas/types';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { CHAT_ID, SalonServer, button, connectSession, message, openSalon } from '../salon/testing';
import { ChatCostSummary } from './chat-cost-summary';
import { InspectorToggle } from './inspector-toggle';
import { LineActions } from './line-actions';
import { LlmInspector } from './llm-inspector';
import { SalonLlmLogs } from './llm-logs';
import { LlmLogViewerModal } from './log-viewer-modal';
import { SALON_KEEPING } from './salon-keeping';
import { dialog, field, log, type, words } from './testing';

@Component({
  selector: 'qt-inspected-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatCostSummary, InspectorToggle, LineActions, LlmInspector],
  providers: [...SALON_PROVIDERS, ...SALON_KEEPING],
  template: `
    <div id="toolbar"><qt-inspector-toggle /><qt-chat-cost-summary /></div>
    @for (line of session.messages(); track line.id) {
      <div [id]="line.id"><qt-line-actions [message]="line" /></div>
    }
    <qt-llm-inspector />
  `,
})
class InspectedSalon {
  readonly session = connectSession();
  readonly llm = inject(SalonLlmLogs);
}

const LOGS = `GET /api/v1/llm-logs?chatId=${CHAT_ID}&includeMessages=true`;
/** What the server answers: one page, three calls long where the real one has 500, of `total` calls. */
const page = (logs: LLMLog[], total = logs.length, offset = 0) => ({ logs, count: logs.length, total, limit: 3, offset });
const COST = `GET /api/v1/chats/${CHAT_ID}?action=cost`;
const lines = () => [message('m-1', 'USER', 'Is it raining?'), message('m-2', 'ASSISTANT', 'It is not.'), message('m-3', 'ASSISTANT', 'Yet.')];
// Newest first, as the server sends them.
const calls = () => [
  log('three', { type: 'TITLE_GENERATION', storytellerRoundId: 'abcdef123456' } as object),
  log('two', { type: 'MEMORY_EXTRACTION', response: { content: '', contentLength: 0, error: 'No answer.' } } as object),
  log('one', { messageId: 'm-2' }),
];

async function open(settings: object = {}, answers: Record<string, unknown> = {}) {
  const server = new SalonServer(lines(), {}, { [LOGS]: () => ({ logs: calls() }), settings, ...answers });
  const salon = await openSalon(InspectedSalon, [
    fakeSession().provider,
    { provide: WorkspaceTabRef, useValue: { id: 'tab-1', tab: signal({ id: 'tab-1' }), visible: signal(true) } },
    {
      provide: WorkspaceService,
      useValue: { state: signal({ tabs: { 'tab-1': { id: 'tab-1', kind: 'salon' } }, panes: { left: { order: ['tab-1'], activeTabId: 'tab-1' }, right: null }, focusedPane: 'left' }) },
    },
  ]);
  return { ...salon, server };
}
const panel = () => document.querySelector<HTMLElement>('.qt-slide-over-panel')!;
const logIds = () => entries().map((entry) => entry.dataset['logId']);
const buttonNames = () => [...panel().querySelectorAll('button')].map((each) => words(each));
const entries = () => [...panel().querySelectorAll<HTMLElement>('.qt-inspector-entry')];

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the LLM Inspector', () => {
  it('opens from the toolbar on every call, oldest first', async () => {
    const { element, until } = await open();
    await until(() => button(element, 'Toggle LLM Inspector'));
    expect(button(element, 'Toggle LLM Inspector').title).toMatch(/^LLM Inspector \(.+\)$/);
    expect(panel().dataset['open']).toBe('false');
    button(element, 'Toggle LLM Inspector').click();
    await until(() => expect(entries().map((entry) => entry.dataset['logId'])).toEqual(['one', 'two', 'three']));
    expect(words(panel())).toContain('3 entries');
    expect(words(entries()[2])).toContain('Titleround abcdef');
    expect(entries()[1].querySelector('[title="No answer."]')).not.toBeNull();
    button(element, 'Toggle LLM Inspector').click();
    await until(() => expect(panel().dataset['open']).toBe('false'));
  });

  it('opens at the calls behind one line, and marks them', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { element, until } = await open();
    await until(() => button(element.querySelector('#m-2')!, 'View LLM request/response logs'));
    // Offered only where there are any.
    expect(element.querySelector('#m-3 [aria-label="View LLM request/response logs"]')).toBeNull();
    button(element.querySelector('#m-2')!, 'View LLM request/response logs').click();
    await until(() => expect(entries().filter((e) => e.classList.contains('qt-inspector-entry-highlight')).map((e) => e.dataset['logId'])).toEqual(['one']));
    await until(() => expect(scrolled.mock.contexts).toContain(entries()[0]));
  });

  it('shows one kind of call when asked', async () => {
    const { host, until } = await open();
    host.llm.toggleInspector();
    await until(() => expect(entries()).toHaveLength(3));
    type(field(panel(), 'Filter log entries'), 'memory');
    await until(() => expect(entries().map((entry) => entry.dataset['logId'])).toEqual(['two']));
    expect(words(panel())).toContain('1 entry');
    type(field(panel(), 'Filter log entries'), 'storyteller');
    await until(() => expect(entries().map((entry) => entry.dataset['logId'])).toEqual(['three']));
  });

  it('opens a call to its request, response and usage', async () => {
    const { host, until } = await open();
    host.llm.toggleInspector();
    await until(() => expect(entries()).toHaveLength(3));
    entries()[0].querySelector('button')!.click();
    await until(() => expect(words(entries()[0])).toContain('Is it raining?'));
    expect(words(entries()[0])).toContain('Temperature:default');
    expect(words(entries()[0])).toContain('14 chars (attachments)');
    button(entries()[0], 'Response').click();
    await until(() => expect(words(entries()[0])).toContain('Request completed successfully'));
    button(entries()[0], 'Usage').click();
    await until(() => expect(words(entries()[0])).toContain('1,234Total'));
    expect(words(entries()[0])).toContain(`Duration:${(2345 / 1000).toFixed(2)}s`);
  });

  it('reads the calls again when a turn ends, and when asked', async () => {
    const { host, server, session, until } = await open();
    const reads = () => server.asked('GET', '/api/v1/llm-logs').length;
    await until(() => expect(reads()).toBe(1));
    session.streams.waitingForResponse.set(true);
    await until(() => expect(session.streams.responding()).toBe(true));
    expect(reads()).toBe(1);
    session.streams.waitingForResponse.set(false);
    await until(() => expect(reads()).toBe(2));
    host.llm.toggleInspector();
    button(panel(), 'Refresh logs').click();
    await until(() => expect(reads()).toBe(3));
  });

  it('answers its chord, and is not offered while calls are not logged', async () => {
    const chord = () => pressKey('L', document.body, { code: 'KeyL', ctrlKey: true, shiftKey: true });
    const on = await open();
    chord();
    expect(on.host.llm.inspectorOpen()).toBe(true);
    clearBody();
    const off = await open({ llmLoggingSettings: { enabled: false } });
    await off.until(() => expect(off.element.querySelector('[aria-label="Toggle LLM Inspector"]')).toBeNull());
    chord();
    expect(off.host.llm.inspectorOpen()).toBe(false);
    off.host.llm.inspectorOpen.set(true);
    await off.until(() => expect(words(panel())).toContain('LLM logging is disabled.'));
  });
});

describe('the LLM Inspector of a chat with more calls than one page', () => {
  const OLDER_LOGS = `${LOGS}&offset=3`;
  /** Five calls, the newest three on the first page. The second page gives one of them again, as it does when a call was logged in between. */
  const older = () => page([log('one', { messageId: 'm-2' }), log('zero', { messageId: 'm-3' }), log('first')], 1800, 3);
  const lastPage = () => ({ ...older(), total: 5 });

  async function openPanel(answers: Record<string, unknown>, settings: object = {}) {
    const salon = await open(settings, answers);
    salon.host.llm.toggleInspector();
    await salon.until(() => expect(entries().length).toBeGreaterThan(0));
    const reads = (address: string) => salon.server.requests.filter(({ method, path }) => `${method} ${path}` === address).length;
    /** As `until`, but for a page with a request still out, which never settles. */
    const meanwhile = (check: () => void) =>
      vi.waitFor(() => {
        salon.fixture.detectChanges();
        check();
      });
    return { ...salon, reads, meanwhile };
  }

  it('says how many it shows of how many, and offers the older ones', async () => {
    await openPanel({ [LOGS]: () => page(calls(), 1800) });
    expect(words(panel().querySelector('[role="status"]'))).toBe(`Showing the newest 3 of ${(1800).toLocaleString()}`);
    expect(buttonNames()).toContain('Show older calls');
  });

  it('says nothing of the kind when every call is shown', async () => {
    await openPanel({ [LOGS]: () => page(calls(), 3) });
    expect(words(panel())).not.toContain('Showing the newest');
    expect(buttonNames()).not.toContain('Show older calls');
  });

  it('puts the next page before the rest, each call once, and stops offering at the end', async () => {
    const { until, reads } = await openPanel({ [LOGS]: () => page(calls(), 5), [OLDER_LOGS]: lastPage });
    button(panel(), 'Show older calls').click();
    await until(() => expect(logIds()).toEqual(['first', 'zero', 'one', 'two', 'three']));
    expect(reads(OLDER_LOGS)).toBe(1);
    expect(words(panel())).not.toContain('Showing the newest');
    expect(buttonNames()).not.toContain('Show older calls');
    // The button is gone; the keyboard is still in the panel.
    expect(panel().contains(document.activeElement)).toBe(true);
  });

  it('counts the calls read so far, and goes on offering while there are more', async () => {
    const { until } = await openPanel({ [LOGS]: () => page(calls(), 1800), [OLDER_LOGS]: older });
    button(panel(), 'Show older calls').click();
    await until(() => expect(words(panel().querySelector('[role="status"]'))).toBe(`Showing the newest 5 of ${(1800).toLocaleString()}`));
    expect(buttonNames()).toContain('Show older calls');
  });

  it('offers them also when the filter hides every call read so far', async () => {
    const { until } = await openPanel({ [LOGS]: () => page(calls(), 1800) });
    type(field(panel(), 'Filter log entries'), 'image');
    await until(() => expect(entries()).toHaveLength(0));
    expect(words(panel())).toContain('Showing the newest 3 of');
    expect(buttonNames()).toContain('Show older calls');
  });

  it('reads one page for two clicks', async () => {
    let answer!: (body: unknown) => void;
    const held = new Promise((resolve) => (answer = resolve));
    const { server, until, meanwhile } = await openPanel({ [LOGS]: () => page(calls(), 1800), [OLDER_LOGS]: () => held });
    const offered = button(panel(), 'Show older calls');
    offered.click();
    offered.click();
    await meanwhile(() => expect(button(panel(), 'Loading older calls…').disabled).toBe(true));
    answer(older());
    await until(() => expect(entries()).toHaveLength(5));
    await until(() => expect(button(panel(), 'Show older calls').disabled).toBe(false));
    expect(server.asked('GET', '/api/v1/llm-logs')).toHaveLength(2);
  });

  it('keeps what it has when a page cannot be read, and tries again when asked', async () => {
    let broken = true;
    const { until, toasts } = await openPanel({
      [LOGS]: () => page(calls(), 5),
      [OLDER_LOGS]: () => (broken ? jsonResponse({ error: 'Failed to list LLM logs' }, 500) : lastPage()),
    });
    button(panel(), 'Show older calls').click();
    await until(() => expect(button(panel(), 'Try again').disabled).toBe(false));
    expect(logIds()).toEqual(['one', 'two', 'three']);
    expect(words(panel())).toContain('Showing the newest 3 of 5');
    // The button says it; a toast about a failed refresh would be untrue.
    expect(toasts.warning).not.toHaveBeenCalled();
    broken = false;
    button(panel(), 'Try again').click();
    await until(() => expect(entries()).toHaveLength(5));
  });

  it('reads the newest calls after an older page, when a turn ends while that page is on its way', async () => {
    let answer!: (body: unknown) => void;
    const held = new Promise((resolve) => (answer = resolve));
    let asked = 0;
    const { session, until, meanwhile, reads } = await openPanel({
      [LOGS]: () => page(calls(), 5),
      [OLDER_LOGS]: () => (asked++ === 0 ? held : lastPage()),
    });
    button(panel(), 'Show older calls').click();
    await meanwhile(() => expect(reads(OLDER_LOGS)).toBe(1));
    session.streams.waitingForResponse.set(true);
    await meanwhile(() => expect(session.streams.responding()).toBe(true));
    session.streams.waitingForResponse.set(false);
    await meanwhile(() => expect(session.streams.responding()).toBe(false));
    expect(reads(LOGS)).toBe(1);
    answer(lastPage());
    await until(() => expect(reads(LOGS)).toBe(2));
    await until(() => expect(reads(OLDER_LOGS)).toBe(2));
    expect(entries()).toHaveLength(5);
  });

  it('reads the older page after a refresh that is under way, and cancels neither', async () => {
    let answer!: (body: unknown) => void;
    const held = new Promise((resolve) => (answer = resolve));
    let asked = 0;
    const { host, until, meanwhile, reads } = await openPanel({
      [LOGS]: () => (asked++ === 0 ? page(calls(), 5) : held),
      [OLDER_LOGS]: () => page([log('two'), log('one')], 6, 3),
    });
    host.llm.refresh();
    await meanwhile(() => expect(reads(LOGS)).toBe(2));
    // A refresh does not switch the button off: that would take the keyboard out of the panel.
    expect(button(panel(), 'Show older calls').disabled).toBe(false);
    button(panel(), 'Show older calls').click();
    await meanwhile(() => expect(button(panel(), 'Loading older calls…').disabled).toBe(true));
    expect(reads(OLDER_LOGS)).toBe(0);
    answer(page([log('newest'), ...calls().slice(0, 2)], 6));
    await until(() => expect(logIds()).toEqual(['one', 'two', 'three', 'newest']));
    expect(reads(LOGS)).toBe(2);
    expect(reads(OLDER_LOGS)).toBe(1);
  });

  it('offers a line its calls once the page that holds them is read, and lets go of the marked line', async () => {
    const { element, host, until } = await openPanel({ [LOGS]: () => page(calls(), 5), [OLDER_LOGS]: lastPage });
    const ofLine = '#m-3 [aria-label="View LLM request/response logs"]';
    expect(element.querySelector(ofLine)).toBeNull();
    host.llm.inspect('m-2');
    button(panel(), 'Show older calls').click();
    await until(() => expect(element.querySelector(ofLine)).not.toBeNull());
    expect(host.llm.inspectedMessageId()).toBeNull();
  });
});

describe('the LLM Inspector whose calls cannot be read', () => {
  it('says so instead of saying that there are none, and reads them when asked', async () => {
    let broken = true;
    const { host, until } = await open({}, {
      [LOGS]: () => (broken ? jsonResponse({}, 500) : page(calls())),
    });
    host.llm.toggleInspector();
    await until(() => expect(words(panel())).toContain('The logged calls could not be read.'));
    expect(words(panel())).not.toContain('No log entries yet.');
    broken = false;
    button(panel(), 'Retry').click();
    await until(() => expect(entries()).toHaveLength(3));
    // The alert went when its button was pressed; the keyboard is still in the panel.
    expect(panel().contains(document.activeElement)).toBe(true);
  });
});

describe('the chat’s totals', () => {
  it('are in the toolbar when Settings asks for them', async () => {
    const cost = { totalTokens: 15300, estimatedCostUSD: 0.42, priceSource: 'openrouter-estimate' };
    const { element, until } = await open({ tokenDisplaySettings: { showChatTotals: true } }, { [COST]: cost });
    await until(() => expect(words(element.querySelector('#toolbar'))).toMatch(/15\.3K tokens.*\$0\.42/));
    expect(element.querySelector('#toolbar [title^="Cost estimated"]')).not.toBeNull();
  });

  it('are neither read nor drawn otherwise', async () => {
    const { element, server, until } = await open();
    await until(() => button(element, 'Toggle LLM Inspector'));
    expect(server.asked('GET', `/api/v1/chats/${CHAT_ID}?action=cost`)).toEqual([]);
    expect(words(element.querySelector('#toolbar'))).toBe('');
  });
});

describe('the log viewer', () => {
  @Component({
    selector: 'qt-viewer-host',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [LlmLogViewerModal],
    template: `<qt-llm-log-viewer-modal [logs]="logs()" (closed)="logs.set([])" />`,
  })
  class ViewerHost {
    readonly logs = signal([log('one'), log('two', { request: { messageCount: 1, toolCount: 0, messages: [{ role: 'user', content: 'x'.repeat(600), contentLength: 600, hasAttachments: false }] } } as object)]);
  }

  it('shows one call at a time, a long text cut until asked for, and nothing with no logs', async () => {
    const { fixture } = mount(ViewerHost);
    await settle(fixture);
    expect(words(dialog())).toContain('Is it raining?');
    const select = dialog()!.querySelector('select')!;
    select.selectedIndex = 1;
    select.dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(words(dialog())).not.toContain('x'.repeat(501));
    button(dialog()!, 'Show all 600 chars').click();
    await settle(fixture);
    expect(words(dialog())).toContain('x'.repeat(600));
    button(dialog()!, 'Close').click();
    await settle(fixture);
    expect(dialog()).toBeNull();
  });
});
