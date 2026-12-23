import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * What is wrong with a section, under its fields: errors in the destructive colour, warnings muted behind a ⚠. The port of `IssueLines`.
 * Among spaced fields, draw it only when there is something to say: an empty one still takes its space, and give it their `space-y-*`.
 */
@Component({
  selector: 'qt-issue-lines',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @for (message of errors(); track $index) {
      <p class="text-xs qt-text-destructive">{{ message }}</p>
    }
    @for (message of warnings(); track $index) {
      <p class="text-xs qt-text-secondary">⚠ {{ message }}</p>
    }
  `,
})
export class IssueLines {
  readonly errors = input<readonly string[]>([]);
  readonly warnings = input<readonly string[]>([]);
}
