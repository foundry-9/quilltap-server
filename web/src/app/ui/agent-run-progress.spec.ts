import { ChangeDetectionStrategy, Component } from '@angular/core';

import type { AgentStreamToolCall } from '@/lib/chat/tool-call-fold';

import { clearBody, mount } from '../testing/dom';
import { AgentRunProgress } from './agent-run-progress';

const call = (name: string, more: object = {}) => ({ name, arguments: {}, pending: false, ...more }) as AgentStreamToolCall;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunProgress],
  template: `
    <qt-agent-run-progress label="At work…" listLabel="Enquiries" [toolCalls]="calls" [describe]="describe"><p>thoughts</p></qt-agent-run-progress>
    <qt-agent-run-progress label="Beginning…" listLabel="None yet" [toolCalls]="[]" [describe]="describe" />
  `,
})
class Host {
  protected readonly calls = [call('a', { success: true }), call('b', { success: false }), call('c', { pending: true })];
  protected readonly describe = (at: AgentStreamToolCall) => `Doing ${at.name}`;
}

afterEach(() => clearBody());

describe('AgentRunProgress', () => {
  it('says who is at work and what became of each call', () => {
    const { element } = mount(Host);
    expect(element.textContent).toContain('At work…');
    expect(element.textContent).toContain('thoughts');
    const lines = [...element.querySelectorAll('ul[aria-label="Enquiries"] li')];
    expect(lines.map((line) => line.textContent!.trim())).toEqual(['Doing a', 'Doing b', 'Doing c']);
    expect(lines.map((line) => line.querySelector('qt-icon')?.getAttribute('data-icon'))).toEqual(['check', 'close', 'thinking']);
    expect(lines[2].querySelector('qt-quill-animation')).toBeTruthy();
    expect(element.querySelector('ul[aria-label="None yet"]')).toBeNull();
  });
});
