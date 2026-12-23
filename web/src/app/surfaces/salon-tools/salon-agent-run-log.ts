import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { SalonSession } from '../salon/salon-session';
import { AgentRunLog } from './agent-run-log';

/** What an answerer or a researcher is doing while the chat waits on it: across the Salon above the composer, or in the flow of a held roll (the `agent-run-log` slot). */
@Component({
  selector: 'qt-salon-agent-run-log',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunLog],
  host: { class: 'contents' },
  template: `<qt-agent-run-log [scope]="session.chatId() || null" [variant]="variant()" />`,
})
export class SalonAgentRunLog {
  readonly variant = input<'strip' | 'inline'>('strip');

  protected readonly session = inject(SalonSession);
}
