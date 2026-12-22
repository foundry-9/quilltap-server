/**
 * The page toolbar's content, tab by tab. The port of
 * `components/providers/page-toolbar-provider.tsx` and
 * `components/workspace/tab-toolbar.tsx`.
 *
 * There is one page toolbar and two panes, so what a view puts in the toolbar
 * is kept per tab and the toolbar shows the content of the tab in front
 * (`focusedActiveTab`). While that tab's pane has a dialog over it, the tab's
 * toolbar content is inert and dimmed until the dialog closes (#645).
 *
 * - {@link PageToolbar}: what a view injects to place content. `qt-tab-view`
 *   provides one per tab.
 * - {@link TabToolbarLeft}, {@link TabToolbarRight}: the same, from a template.
 * - {@link WorkspaceToolbar}: the registry, and what the toolbar draws now.
 */

import {
  DestroyRef,
  Directive,
  Injectable,
  TemplateRef,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';

import type { ConversationSearchSource } from '@/lib/chat/conversation-search';
import { focusedActiveTab, focusedPaneId } from '@/lib/workspace/workspace-reducer';

import { DialogLayerService } from '../ui/dialog-layer';
import { WorkspaceTabRef } from './workspace-tab';
import { WorkspaceService } from './workspace.service';

interface ToolbarSlots {
  left: TemplateRef<unknown> | null;
  right: TemplateRef<unknown> | null;
  /** The tab's in-conversation search source (Salon tabs only). */
  search: ConversationSearchSource | null;
}
type ToolbarSide = keyof ToolbarSlots;

const EMPTY_SLOTS: ToolbarSlots = { left: null, right: null, search: null };

/**
 * What a view places in the page toolbar: React's `usePageToolbar()`. Inside
 * a tab it is that tab's own; the content is drawn only while the tab is in
 * front.
 */
export abstract class PageToolbar {
  /** Content for the toolbar's left group (a project link in a chat). */
  abstract setLeftContent(content: TemplateRef<unknown> | null): void;
  /** Content for the toolbar's right group (a token and cost summary). */
  abstract setRightContent(content: TemplateRef<unknown> | null): void;
  /** The open conversation the search bar looks inside first: set by the Salon, null everywhere else. */
  abstract setConversationSearch(source: ConversationSearchSource | null): void;
}

/** Every tab's toolbar content, and what the one page toolbar shows now. */
@Injectable({ providedIn: 'root' })
export class WorkspaceToolbar {
  private readonly workspace = inject(WorkspaceService);
  private readonly dialogs = inject(DialogLayerService);
  private readonly toolbars = signal<Record<string, ToolbarSlots>>({});

  private readonly front = computed<ToolbarSlots>(() => {
    const tabId = focusedActiveTab(this.workspace.state())?.id ?? null;
    return (tabId ? this.toolbars()[tabId] : null) ?? EMPTY_SLOTS;
  });

  /** The left content of the tab in front. */
  readonly left: Signal<TemplateRef<unknown> | null> = computed(() => this.front().left);
  /** The right content of the tab in front. */
  readonly right: Signal<TemplateRef<unknown> | null> = computed(() => this.front().right);
  /** The conversation the search bar looks inside first, when the tab in front is a Salon. */
  readonly conversationSearch: Signal<ConversationSearchSource | null> = computed(() => this.front().search);
  /** A dialog is over the pane in front: its tab's actions wait until it closes. */
  readonly covered: Signal<boolean> = computed(() =>
    Boolean(this.dialogs.paneDialogsOpen()[focusedPaneId(this.workspace.state())]),
  );

  setSlot<K extends ToolbarSide>(tabId: string, side: K, content: ToolbarSlots[K]): void {
    this.toolbars.update((previous) => {
      const existing = previous[tabId] ?? EMPTY_SLOTS;
      if (existing[side] === content) return previous;
      return { ...previous, [tabId]: { ...existing, [side]: content } };
    });
  }

  clearTab(tabId: string): void {
    this.toolbars.update((previous) => {
      if (!(tabId in previous)) return previous;
      const next = { ...previous };
      delete next[tabId];
      return next;
    });
  }
}

/**
 * One tab's {@link PageToolbar}: writes into the registry under the tab's id
 * and clears its entry when the tab closes. Provided by `qt-tab-view`.
 */
@Injectable()
export class TabPageToolbar extends PageToolbar {
  private readonly registry = inject(WorkspaceToolbar);
  private readonly tabId = inject(WorkspaceTabRef).id;

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => this.registry.clearTab(this.tabId));
  }

  setLeftContent(content: TemplateRef<unknown> | null): void {
    this.registry.setSlot(this.tabId, 'left', content);
  }

  setRightContent(content: TemplateRef<unknown> | null): void {
    this.registry.setSlot(this.tabId, 'right', content);
  }

  setConversationSearch(source: ConversationSearchSource | null): void {
    this.registry.setSlot(this.tabId, 'search', source);
  }
}

/**
 * A view's content for the toolbar's left group, as a template:
 * `<ng-template qtTabToolbarLeft>…</ng-template>`. Placed while the template
 * exists; removed with it.
 */
@Directive({ selector: 'ng-template[qtTabToolbarLeft]' })
export class TabToolbarLeft {
  constructor() {
    const toolbar = inject(PageToolbar, { optional: true });
    toolbar?.setLeftContent(inject<TemplateRef<unknown>>(TemplateRef));
    inject(DestroyRef).onDestroy(() => toolbar?.setLeftContent(null));
  }
}

/** A view's content for the toolbar's right group: `<ng-template qtTabToolbarRight>…</ng-template>`. */
@Directive({ selector: 'ng-template[qtTabToolbarRight]' })
export class TabToolbarRight {
  constructor() {
    const toolbar = inject(PageToolbar, { optional: true });
    toolbar?.setRightContent(inject<TemplateRef<unknown>>(TemplateRef));
    inject(DestroyRef).onDestroy(() => toolbar?.setRightContent(null));
  }
}
