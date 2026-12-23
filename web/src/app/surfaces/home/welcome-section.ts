import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The greeting at the head of the home page: one line, beside the quick
 * actions. The port of `WelcomeSection`
 * (`components/homepage/WelcomeSection.tsx`).
 */
@Component({
  selector: 'qt-home-welcome',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-homepage-welcome">
      <h1 class="qt-heading-2">
        @if (firstVisit()) {Welcome to Quilltap} @else {Welcome back}, <span class="qt-text-brand">{{ displayName() }}</span>!
      </h1>
    </div>
  `,
})
export class WelcomeSection {
  readonly displayName = input.required<string>();
  /** No chats yet: greet a newcomer rather than welcome them "back". */
  readonly firstVisit = input(false);
}
