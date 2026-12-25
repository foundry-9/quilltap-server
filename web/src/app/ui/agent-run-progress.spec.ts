import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { AgentStreamToolCall } from '@/lib/chat/tool-call-fold';

import { clearBody, mount, settle } from '../testing/dom';
import { AgentRunProgress } from './agent-run-progress';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunProgress],
  template: `
    <qt-agent-run-progress
      label="Brahma is drafting…"
      listLabel="Brahma's searches"
      [toolCalls]="calls()"
      [reasoning]="reasoning()"
      [describe]="describe"
    />
  `,
})
class Host {
  readonly calls = signal<AgentStreamToolCall[]>([]);
  readonly reasoning = signal('');
  readonly describe = (call: AgentStreamToolCall) => `Doing ${call.name}`;
}

afterEach(clearBody);

describe('AgentRunProgress', () => {
  it('names who is at work, and nothing else until something happens', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    expect(element.textContent!.trim()).toBe('Brahma is drafting…');
    expect(element.querySelector('ul')).toBeNull();
    expect(element.querySelector('qt-thinking-block')).toBeNull();
  });

  it('lists each call with its state, and shows the reasoning open', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.calls.set([
      { name: 'one', pending: true },
      { name: 'two', pending: false, success: false },
      { name: 'three', pending: false, success: true },
    ] as AgentStreamToolCall[]);
    fixture.componentInstance.reasoning.set('Now *where* was it?');
    await settle(fixture);
    const items = [...element.querySelectorAll('[aria-label="Brahma\'s searches"] > li')];
    expect(items.map((item) => item.querySelector(':scope > span')!.textContent)).toEqual(['Doing one', 'Doing two', 'Doing three']);
    expect(items[0].querySelector('.qt-thinking-indicator')).toBeTruthy();
    expect(items[1].querySelector('.qt-text-danger')).toBeTruthy();
    expect(items[2].querySelector('.qt-text-success')).toBeTruthy();
    expect(element.querySelector('details')!.open).toBe(true);
    expect(element.querySelector('.qt-chat-thinking-label')!.textContent).toBe('Thinking…');
    await vi.waitFor(() => expect(element.querySelector('.qt-chat-thinking-body')!.textContent).toContain('where'), 10_000);
  });
});
