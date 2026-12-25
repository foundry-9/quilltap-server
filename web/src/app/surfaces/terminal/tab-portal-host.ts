import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, effect, inject, input, untracked } from '@angular/core';

import { WorkspacePortals, portalKey } from '../../workspace/workspace-tab';

/**
 * The place in a chat's terminal or document tab that the Salon draws the pane into.
 * The pane stays part of the kept-alive Salon view, so its shell or editor survives
 * a tab switch; this element only registers where it goes.
 *
 * So the tab is empty until the Salon draws into it, here as there.
 */
@Component({
  selector: 'qt-tab-portal-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'qt-tab-portal-host' },
  template: `<div class="qt-tab-portal-mount"></div>`,
})
export class TabPortalHost {
  readonly kind = input.required<'terminal' | 'document'>();
  readonly chatId = input.required<string>();
  readonly docId = input<string>();

  constructor() {
    const portals = inject(WorkspacePortals);
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    let registered: string | null = null;
    const register = (key: string | null) => {
      if (registered && registered !== key) portals.setNode(registered, null);
      registered = key;
      if (key) portals.setNode(key, host.querySelector<HTMLElement>('.qt-tab-portal-mount'));
    };
    effect(() => {
      const key = portalKey(this.kind(), this.chatId(), this.docId());
      untracked(() => register(key));
    });
    inject(DestroyRef).onDestroy(() => register(null));
  }
}
