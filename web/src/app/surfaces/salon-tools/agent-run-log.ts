import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, input, viewChild } from '@angular/core';

import { agentRunLabel, agentRunListLabel, describeAgentRunActivity } from '@/lib/agent-runs/describe';

import { injectAgentRuns } from '../../data/agent-runs';
import { AgentRunProgress } from '../../ui/agent-run-progress';

/** How near the bottom counts as following the log. */
const FOLLOW_SLACK_PX = 48;

const VARIANT_CLASS = {
  strip: 'qt-agent-run-log qt-agent-run-log-strip',
  header: 'qt-agent-run-log qt-agent-run-log-header',
  inline: 'qt-agent-run-log',
} as const;

/**
 * The tool loops under way in a scope that have no stream of their own (a
 * Carina answerer, Brahma consulted inline, a custom tool's researcher): who
 * is at work, a line per tool call, the reasoning as it arrives. The port of
 * `AgentRunLog` (`components/agent-stream/AgentRunLog.tsx`). It draws nothing
 * while nothing is running. Mount it wherever such a run can be started from;
 * a dialog mounts it only while its own request is out.
 *
 * @example
 * <qt-agent-run-log [scope]="chatId()" variant="strip" />
 * @if (running()) { <qt-agent-run-log [scope]="WORKBENCH_AGENT_RUN_SCOPE" variant="header" /> }
 */
@Component({
  selector: 'qt-agent-run-log',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunProgress],
  host: { class: 'contents' },
  template: `
    @if (runs().length > 0) {
      <!-- A region that scrolls must be reachable without a mouse. -->
      <section #box aria-label="Enquiries under way" data-testid="agent-run-log" tabindex="0" [class]="boxClass()" (scroll)="follow(box)">
        @for (run of runs(); track run.id) {
          <qt-agent-run-progress
            [label]="label(run)"
            [listLabel]="listLabel(run)"
            [toolCalls]="run.toolCalls"
            [reasoning]="run.reasoning"
            [describe]="describe"
          />
        }
      </section>
    }
  `,
})
export class AgentRunLog {
  /** A chat's id, or `WORKBENCH_AGENT_RUN_SCOPE`. Null reads nothing. */
  readonly scope = input.required<string | null>();
  /** `strip` crosses the Salon above the composer, `header` sits over a dialog's content, `inline` flows with what is round it. */
  readonly variant = input<keyof typeof VARIANT_CLASS>('inline');

  protected readonly runs = injectAgentRuns(() => this.scope());
  protected readonly boxClass = computed(() => VARIANT_CLASS[this.variant()]);
  protected readonly label = agentRunLabel;
  protected readonly listLabel = agentRunListLabel;
  protected readonly describe = describeAgentRunActivity;

  private readonly box = viewChild<ElementRef<HTMLElement>>('box');
  /** The newest line is followed until the reader scrolls up. */
  private following = true;
  private shown: HTMLElement | null = null;

  constructor() {
    afterRenderEffect(() => {
      this.runs();
      const box = this.box()?.nativeElement ?? null;
      if (box && box !== this.shown) {
        // It may have appeared out of sight, over a dialog scrolled down to its Run button.
        this.following = true;
        box.scrollIntoView?.({ block: 'nearest' });
      }
      this.shown = box;
      if (box && this.following) box.scrollTop = box.scrollHeight;
    });
  }

  protected follow(box: HTMLElement): void {
    this.following = box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_SLACK_PX;
  }
}
