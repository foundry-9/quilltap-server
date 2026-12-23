import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input, type OnInit } from '@angular/core';

/**
 * Something the Salon owns, drawn in another tab's element: the port of the
 * `createPortal` calls in `SalonModePanes`. It moves itself before its content
 * is drawn, so a terminal in it opens where it will stay; it is removed by
 * hand, since it no longer sits where Angular made it.
 */
@Component({
  selector: 'qt-portal-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'qt-salon-portaled-pane' },
  template: `<ng-content />`,
})
export class PortalPane implements OnInit {
  readonly target = input.required<HTMLElement>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.host.remove());
  }

  ngOnInit(): void {
    this.target().appendChild(this.host);
  }
}
