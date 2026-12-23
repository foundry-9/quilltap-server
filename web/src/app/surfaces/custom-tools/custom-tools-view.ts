import { ChangeDetectionStrategy, Component, effect, inject, signal, untracked, viewChild } from '@angular/core';

import { entityTabTitle } from '@/lib/workspace/tab-meta';
import type { CustomToolsTabPayload } from '@/lib/workspace/types';

import { WorkspaceTabRef, tabTitle } from '../../workspace/workspace-tab';
import { WorkbenchEditor, type DefinitionPlace, type NewDefinition } from './workbench-editor';
import { WorkbenchLibrary } from './workbench-library';

/** What the tab shows: the library, a file, or a new definition. */
interface Page {
  source?: DefinitionPlace;
  create?: NewDefinition;
}

function pageOf(payload: CustomToolsTabPayload | undefined): Page {
  if (payload?.create) return { create: { mountPointId: payload.mountPointId } };
  if (payload?.mountPointId && payload.path) return { source: { mountPointId: payload.mountPointId, path: payload.path } };
  return {};
}

/**
 * Pascal's Workbench, tab `custom-tools`: the library of definitions, and the
 * editor of one, drawn in the library's place. The tab's payload says which
 * it opens with. The port of `CustomToolsView`
 * (`app/custom-tools/CustomToolsView.tsx`).
 */
@Component({
  selector: 'qt-custom-tools-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WorkbenchEditor, WorkbenchLibrary],
  host: { class: 'contents' },
  template: `
    <!-- Each page is drawn afresh: an editor holds one definition from first to last. -->
    @for (at of [page()]; track at) {
      @if (at.source || at.create) {
        <qt-workbench-editor [source]="at.source" [create]="at.create" (left)="page.set({})" (otherAsked)="page.set({ source: $event })" />
      } @else {
        <qt-workbench-library
          (openAsked)="page.set({ source: $event })"
          (createAsked)="page.set({ create: {} })"
          (duplicateAsked)="page.set({ create: { template: $event } })"
        />
      }
    }
  `,
})
export class CustomToolsView {
  private readonly tab = inject(WorkspaceTabRef, { optional: true })?.tab;
  private readonly editor = viewChild(WorkbenchEditor);
  private payload = this.payloadNow();
  protected readonly page = signal<Page>(pageOf(this.payload));

  constructor() {
    // The editor names the tab for the definition it holds; the library gives it its own name back.
    tabTitle(() => (this.page().source || this.page().create ? null : entityTabTitle('custom-tools', null)));

    // Something elsewhere has asked this tab for another page: a new definition, with the library open.
    effect(() => {
      const payload = this.payloadNow();
      if (payload === this.payload) return;
      this.payload = payload;
      untracked(() => void this.turnTo(pageOf(payload)));
    });
  }

  private payloadNow(): CustomToolsTabPayload | undefined {
    return this.tab?.().payload as CustomToolsTabPayload | undefined;
  }

  private async turnTo(page: Page): Promise<void> {
    if ((await this.editor()?.mayLeave()) ?? true) this.page.set(page);
  }
}
