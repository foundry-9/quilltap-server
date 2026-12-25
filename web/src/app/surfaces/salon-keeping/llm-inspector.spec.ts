import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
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
