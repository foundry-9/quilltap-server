import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { CharacterPageContext } from './page-context';

/**
 * The page's one save status: *All changes saved*, *Saving…*, *Could not save
 * Personality — Retry*. A polite live region. The port of `SaveStatusChip`
 * (`app/aurora/[id]/components/SaveStatusChip.tsx`).
 */
@Component({
  selector: 'qt-save-status-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @let now = status();
    <span
      role="status"
      aria-live="polite"
      class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium"
      [class]="now.state === 'error' ? 'qt-border-destructive qt-text-destructive' : 'qt-border-default qt-text-secondary'"
      [attr.data-save-state]="now.state"
    >
      <span aria-hidden="true" class="h-2 w-2 rounded-full" [class]="dot()"></span>
      @switch (now.state) {
        @case ('saved') {All changes saved}
        @case ('editing') {Editing — saved when you leave the field}
        @case ('saving') {Saving…}
        @case ('error') {
          Could not save {{ now.label }} —
          <button type="button" class="underline font-semibold" (click)="retry()">Retry</button>
        }
      }
    </span>
  `,
})
export class SaveStatusChip {
  private readonly page = inject(CharacterPageContext);
  protected readonly status = this.page.autosave.status;
  protected readonly dot = computed(() => {
    const { state } = this.status();
    return state === 'error' ? 'qt-bg-destructive' : state === 'saved' ? 'qt-bg-success' : 'qt-bg-muted-foreground';
  });

  protected retry(): void {
    void this.page.autosave.engine.retry();
  }
}
