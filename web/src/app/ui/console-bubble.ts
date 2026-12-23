import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * One row of a console transcript in the shared `qt-help-*` chat-bubble style:
 * the speaker's avatar (assistant side only), the bubble's tail, then whatever
 * the bubble holds. The port of `ConsoleBubble`
 * (`components/help-chat/ConsoleBubble.tsx`), for the help chat and the Brahma
 * Console. The avatar is the content marked `qtConsoleAvatar`; the user's side
 * is given none.
 *
 * @example
 * <qt-console-bubble side="assistant">
 *   <div qtConsoleAvatar class="qt-help-avatar">A</div>
 *   <div class="qt-help-msg-assistant">Good evening.</div>
 * </qt-console-bubble>
 */
@Component({
  selector: 'qt-console-bubble',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex items-start" [class.flex-row-reverse]="side() === 'user'" [class.flex-row]="side() !== 'user'">
      <ng-content select="[qtConsoleAvatar]" />
      <svg
        class="qt-help-tail"
        [class.qt-help-tail-user]="side() === 'user'"
        [class.qt-help-tail-assistant]="side() !== 'user'"
        viewBox="0 0 10 16"
        fill="currentColor"
      >
        <path [attr.d]="side() === 'user' ? 'M0 0 L10 8 L0 16 Z' : 'M10 0 L0 8 L10 16 Z'" />
      </svg>
      <ng-content />
    </div>
  `,
})
export class ConsoleBubble {
  readonly side = input.required<'user' | 'assistant'>();
}
