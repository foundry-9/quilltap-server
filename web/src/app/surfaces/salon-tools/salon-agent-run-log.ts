import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { SalonSession } from '../salon/salon-session';
import { AgentRunLog } from './agent-run-log';

/** What an answerer or a researcher is doing while the chat waits on it, above the composer (the Salon's `agent-run-log` slot). */
@Component({
  selector: 'qt-salon-agent-run-log',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunLog],
  host: { class: 'contents' },
  template: `<qt-agent-run-log [scope]="session.chatId() || null" variant="strip" />`,
})
export class SalonAgentRunLog {
  protected readonly session = inject(SalonSession);
}
