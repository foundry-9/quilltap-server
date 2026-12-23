import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** The red box a data dialog says a failure in. */
@Component({
  selector: 'qt-data-error-box',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="p-3 qt-bg-destructive/10 border qt-border-destructive rounded-lg">
      <p class="text-sm qt-text-destructive">{{ message() }}</p>
    </div>
  `,
})
export class ErrorBox {
  readonly message = input.required<string>();
}
