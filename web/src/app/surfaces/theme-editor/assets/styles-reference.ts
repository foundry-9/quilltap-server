import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import type { DraftDetail } from '@/lib/themes/drafts/types';
import type { HookDef } from '@/lib/themes/hooks';
import { filterTokenEntries, imageEntries, tokenEntries } from '@/lib/ui/theme-editor/styles-model';
import { hookGroups, hookSelectors } from '@/lib/ui/theme/hook-groups';

import { InspectService } from '../../theme-specimens/inspect/inspect.service';
import { mintId, valueOf } from '../dom';
import { DraftEditing } from '../editing';
import { SelectValue } from '../select-value';

type Tab = 'hooks' | 'tokens' | 'images';

const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'hooks', label: 'Hooks' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'images', label: 'Images' },
];

const SEARCHES: Readonly<Record<Tab, { label: string; placeholder: string }>> = {
  hooks: { label: 'Search the hooks', placeholder: 'Label, class or state' },
  tokens: { label: 'Search the tokens and primitives', placeholder: 'Name, label or value' },
  images: { label: 'Search the images', placeholder: 'File name' },
};

/** How many token rows are drawn at once; a search narrows the rest. */
export const TOKEN_ROW_LIMIT = 60;

/** One hook: what it is, the selectors it can be written as, and where the page wears it. The port of `HookEntry`. */
@Component({
  selector: 'qt-hook-entry',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SelectValue],
  host: { class: 'block' },
  template: `
    @let def = hook();
    <p class="qt-text-small font-medium">{{ def.label }}</p>
    <p class="qt-text-xs font-mono qt-text-secondary break-all">.{{ def.className }}</p>
    @if (def.description) {
      <p class="qt-text-xs qt-text-secondary mt-1">{{ def.description }}</p>
    }
    <div class="flex items-center gap-2 mt-1 flex-wrap">
      @if (selectors().length > 1) {
        <label [attr.for]="selectId" class="sr-only">Which {{ def.label.toLowerCase() }} to select</label>
        <select [id]="selectId" class="qt-select qt-select-sm min-w-0 flex-1" [qtSelectValue]="chosen()" (change)="chosen.set(valueOf($event))">
          @for (selector of selectors(); track selector.selector) {
            <option [value]="selector.selector">{{ selector.label }}</option>
          }
        </select>
      }
      <button type="button" class="qt-button qt-button-secondary qt-button-sm" [attr.aria-label]="'Insert ' + chosen()" (click)="inserted.emit(chosen())">Insert</button>
      <button type="button" class="qt-button qt-button-ghost qt-button-sm" [attr.aria-label]="'Inspect ' + def.label.toLowerCase() + ' on the page'" (click)="inspectOnPage()">Inspect this</button>
    </div>
    @if (notFound()) {
      <p class="qt-text-xs qt-text-secondary mt-1" role="status">Nothing on the page wears it just now. <button type="button" class="qt-inline-link" (click)="inspector.showInGallery(def.className)">Show it in the gallery</button></p>
    }
  `,
})
export class HookEntry {
  readonly hook = input.required<HookDef>();
  readonly inserted = output<string>();

  protected readonly inspector = inject(InspectService);
  protected readonly selectId = mintId('hook-selector');
  protected readonly valueOf = valueOf;
  protected readonly selectors = computed(() => hookSelectors(this.hook()));
  protected readonly chosen = linkedSignal(() => this.selectors()[0].selector);
  protected readonly notFound = signal(false);

  protected inspectOnPage(): void {
    this.notFound.set(!this.inspector.inspectHook(this.hook().className));
  }
}

/**
 * The reference beside the custom CSS: the hook catalogue, the tokens and
 * primitives, and the draft's images, each searchable, each entry inserting
 * its selector, `var(--name)` or `url()` at the caret. It stands in for
 * completion. The port of
 * `components/theme-editor/assets/StylesReference.tsx`.
 */
@Component({
  selector: 'qt-styles-reference',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HookEntry],
  host: { class: 'block min-w-0' },
  template: `
    <section class="qt-card p-3 space-y-2 min-w-0" [attr.aria-labelledby]="uid + '-heading'">
      <h4 [id]="uid + '-heading'" class="qt-heading-4">Reference</h4>
      <p class="qt-text-xs qt-text-secondary">Choose an entry to set it down at the caret.</p>
      <div role="group" aria-label="What to look up" class="flex">
        @for (choice of TABS; track choice.id) {
          <button
            type="button"
            class="qt-button qt-button-sm"
            [class.qt-button-primary]="tab() === choice.id"
            [class.qt-button-secondary]="tab() !== choice.id"
            [attr.aria-pressed]="tab() === choice.id"
            (click)="show(choice.id)"
          >
            {{ choice.label }}
          </button>
        }
      </div>
      <label [attr.for]="uid + '-search'" class="sr-only">{{ SEARCHES[tab()].label }}</label>
      <input
        [id]="uid + '-search'"
        type="search"
        class="qt-input qt-text-small w-full"
        [placeholder]="SEARCHES[tab()].placeholder"
        [value]="query()"
        (input)="query.set(valueOf($event))"
      />

      <div class="max-h-[32rem] overflow-y-auto">
        @switch (tab()) {
          @case ('hooks') {
            @for (group of groups(); track group.surface) {
              <div class="mb-2">
                <h5 class="qt-text-xs font-semibold qt-text-secondary uppercase tracking-wide mt-2">{{ group.title }}</h5>
                <ul [attr.aria-label]="group.title + ' hooks'">
                  @for (hook of group.hooks; track hook.className) {
                    <li class="py-2 border-b qt-border-default last:border-b-0"><qt-hook-entry [hook]="hook" (inserted)="inserted.emit($event)" /></li>
                  }
                </ul>
              </div>
            } @empty {
              <p class="qt-text-xs qt-text-muted">No hook answers to that.</p>
            }
          }
          @case ('tokens') {
            @if (tokenRows().length === 0) {
              <p class="qt-text-xs qt-text-muted">No token or primitive answers to that.</p>
            } @else {
              <ul aria-label="Tokens and primitives">
                @for (entry of drawnTokens(); track entry.name) {
                  <li class="py-2 border-b qt-border-default last:border-b-0 flex items-start gap-2">
                    <div class="min-w-0 flex-1">
                      <p class="qt-text-small font-medium">{{ entry.label }}</p>
                      <p class="qt-text-xs font-mono qt-text-secondary break-all">{{ entry.name }}</p>
                      <p class="qt-text-xs qt-text-muted break-all">{{ entry.value ? 'In ' + mode() + ': ' + entry.value : 'Unset in ' + mode() }}</p>
                    </div>
                    <button type="button" class="qt-button qt-button-secondary qt-button-sm shrink-0" [attr.aria-label]="'Insert ' + entry.insert" (click)="inserted.emit(entry.insert)">Insert</button>
                  </li>
                }
              </ul>
              @if (tokenRows().length > TOKEN_ROW_LIMIT) {
                <p class="qt-text-xs qt-text-muted mt-2">{{ tokenRows().length - TOKEN_ROW_LIMIT }} more; narrow the search to see them.</p>
              }
            }
          }
          @case ('images') {
            @if (imageRows().length === 0) {
              <p class="qt-text-xs qt-text-muted">{{ images().length === 0 ? 'This draft carries no images yet; add them in the Images section.' : 'No image answers to that.' }}</p>
            } @else {
              <ul aria-label="Images">
                @for (entry of imageRows(); track entry.path) {
                  <li class="py-2 border-b qt-border-default last:border-b-0 flex items-center gap-2">
                    @if (entry.url) {
                      <img [src]="entry.url" alt="" class="w-10 h-10 object-cover rounded shrink-0" />
                    } @else {
                      <span class="w-10 h-10 shrink-0" aria-hidden="true"></span>
                    }
                    <p class="qt-text-xs font-mono min-w-0 flex-1 break-all">{{ entry.path }}</p>
                    <button type="button" class="qt-button qt-button-secondary qt-button-sm shrink-0" [attr.aria-label]="'Insert ' + entry.insert" (click)="inserted.emit(entry.insert)">Insert</button>
                  </li>
                }
              </ul>
            }
          }
        }
      </div>
    </section>
  `,
})
export class StylesReference {
  readonly images = input.required<DraftDetail['images']>();
  /** What the chosen entry sets down at the caret. */
  readonly inserted = output<string>();

  private readonly editing = inject(DraftEditing);
  protected readonly uid = mintId('reference');
  protected readonly TABS = TABS;
  protected readonly SEARCHES = SEARCHES;
  protected readonly TOKEN_ROW_LIMIT = TOKEN_ROW_LIMIT;
  protected readonly valueOf = valueOf;

  protected readonly tab = signal<Tab>('hooks');
  protected readonly query = signal('');
  protected readonly mode = computed(() => this.editing.snapshot().mode);

  protected readonly groups = computed(() => hookGroups(this.query()));
  private readonly allTokens = computed(() => tokenEntries(this.editing.tokens(), this.editing.resolved(), this.mode()));
  protected readonly tokenRows = computed(() => filterTokenEntries(this.allTokens(), this.query()));
  protected readonly drawnTokens = computed(() => this.tokenRows().slice(0, TOKEN_ROW_LIMIT));
  protected readonly imageRows = computed(() => imageEntries(this.images(), this.query()));

  protected show(tab: Tab): void {
    // Each list has its own vocabulary; a hook search means nothing among the images.
    if (tab !== this.tab()) this.query.set('');
    this.tab.set(tab);
  }
}
