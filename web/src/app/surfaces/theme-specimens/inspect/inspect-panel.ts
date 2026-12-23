import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output, signal, type OnInit } from '@angular/core';

import { parseColor } from '@/lib/themes/engine/client';
import { inspectHandOffText } from '@/lib/ui/theme-inspect/hand-off';
import type { EditorBridge } from '@/lib/ui/theme-inspect/inspect-mode';
import type { TokenTrace } from '@/lib/ui/theme-inspect/model';
import { sideAwayFromEditor, sourceText, type Side } from '@/lib/ui/theme-inspect/panel';
import type { InspectReport } from '@/lib/ui/theme-inspect/report';

import { Icon } from '../../../ui/icon';

/** Each panel needs ids of its own for its heading and its selector. */
let nextId = 0;

/**
 * Calliope's inspector: the panel for the selected element. The port of
 * `components/theme-inspect/InspectPanel.tsx`.
 *
 * It shows and links; it does not edit. The hook, its variants and states;
 * the tokens that style the element, grouped by what they set, with the value
 * in force where the element is, what each follows and whether the draft sets
 * it; the same for hover, focus and press; the theme's own rules that apply.
 * A token opens its row in the editor; "Write CSS for this" inserts an empty
 * rule for the hook's selector into the Custom CSS section, offering to begin
 * a stylesheet first when there is none.
 *
 * `qt-inspect-layer` draws one per selection, inside an element wearing the
 * house default and marked `data-inspect-ignore`. The selector to write is
 * read from the report once, when the panel is created, as in React. It reads
 * classes, attributes and styles, never the text of what it inspects.
 */
@Component({
  selector: 'qt-inspect-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #groupList let-groups="groups">
      @if (groups.length === 0) {
        <p class="qt-text-xs qt-text-muted">No token reaches it here.</p>
      } @else {
        <div class="space-y-3">
          @for (group of groups; track group.category) {
            <section [attr.aria-label]="group.label">
              <h4 class="qt-text-label-xs">{{ group.label }}</h4>
              <ul class="space-y-1">
                @for (use of group.uses; track use.property) {
                  <li class="border-t qt-border-default pt-1">
                    <p class="qt-text-xs font-mono">{{ use.property }}@if (use.fromCustomCss) {<span class="qt-badge qt-badge-info ml-2">your own CSS</span>}</p>
                    <ul>
                      @for (trace of use.traces; track trace.property) {
                        <ng-container [ngTemplateOutlet]="traceRow" [ngTemplateOutletContext]="{ trace: trace }" />
                      }
                    </ul>
                  </li>
                }
              </ul>
            </section>
          }
        </div>
      }
    </ng-template>

    <ng-template #traceRow let-trace="trace">
      <li class="flex items-start gap-2 py-1">
        @if (colourOf(trace); as colour) {
          <span role="img" [attr.aria-label]="labelOf(trace) + ': ' + colour" class="inline-block w-4 h-4 mt-0.5 rounded border qt-border-default flex-shrink-0" [style.background]="colour"></span>
        } @else {
          <span class="inline-block w-4 h-4 flex-shrink-0" aria-hidden="true"></span>
        }
        <div class="min-w-0 flex-1">
          <p class="qt-text-xs font-medium">{{ labelOf(trace) }}</p>
          <p class="qt-text-xs font-mono qt-text-secondary break-all">{{ trace.name }}@if (trace.property !== trace.name) {<span class="qt-text-muted"> (read as {{ trace.property }})</span>}</p>
          <p class="qt-text-xs qt-text-secondary break-all"><span class="font-mono">{{ valueOf(trace) || '—' }}</span>@if (trace.follows.length > 0) {<ng-container> · follows {{ followsText(trace) }}</ng-container>}</p>
          @if (trace.kind === 'unknown') {
            <p class="qt-text-xs qt-text-muted">Not a registry token: shown by name only.</p>
          } @else if (report().readsDraft) {
            <p class="qt-text-xs qt-text-muted">{{ sourceText(trace) }}</p>
          }
        </div>
        @if (editor() !== null && trace.kind === 'token') {
          <button type="button" class="qt-button qt-button-ghost qt-button-sm flex-shrink-0" (click)="goToToken(trace.name)" [attr.aria-label]="'Show the row for ' + labelOf(trace)">
            <qt-icon name="arrow-right" class="w-3 h-3" />
            <span class="ml-1">Row</span>
          </button>
        }
      </li>
    </ng-template>

    <aside
      [attr.aria-labelledby]="headingId"
      class="qt-card qt-bg-default qt-text p-4 space-y-4 shadow-lg"
      style="position: fixed; bottom: 1rem; width: min(24rem, calc(100vw - 2rem)); max-height: 75vh; overflow-y: auto; z-index: 2147483002"
      [style.left]="side() === 'left' ? '1rem' : null"
      [style.right]="side() === 'right' ? '1rem' : null"
    >
      <div class="flex items-start justify-between gap-2">
        <h2 [id]="headingId" class="qt-heading-4">The inspector</h2>
        <div class="flex items-center gap-1">
          <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="side.set(otherSide())" [attr.aria-label]="'Move the inspector to the ' + otherSide()">
            <qt-icon [name]="otherSide() === 'left' ? 'arrow-left' : 'arrow-right'" class="w-4 h-4" />
          </button>
          <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="closed.emit()" aria-label="Close the inspector">
            <qt-icon name="close" class="w-4 h-4" />
          </button>
        </div>
      </div>

      @if (report().match; as match) {
        <section class="space-y-1" aria-label="The hook">
          <p class="font-medium">{{ match.hook.label }}</p>
          <p class="qt-text-xs font-mono qt-text-secondary">.{{ match.hook.className }}</p>
          <p class="qt-text-xs qt-text-muted">{{ report().surfaceTitle }}</p>
          @if (match.hook.description) {
            <p class="qt-text-xs qt-text-secondary">{{ match.hook.description }}</p>
          }
          @if (match.depth > 0) {
            <p class="qt-text-xs qt-text-secondary">What you chose carries no hook of its own; this is the nearest above it, {{ match.depth }} {{ match.depth === 1 ? 'level' : 'levels' }} up.</p>
          }
          @if (match.variants.length > 0) {
            <p class="qt-text-xs">Which one: @for (variant of match.variants; track variant.attribute) {<span class="font-mono mr-2">{{ variant.attribute }}="{{ variant.value }}"{{ variant.known ? '' : ' (not in the catalogue)' }}</span>}</p>
          }
          @if (match.states.length > 0) {
            <p class="qt-text-xs">State: {{ statesText() }}</p>
          }
          @if (match.alsoOn.length > 0) {
            <p class="qt-text-xs qt-text-secondary">Also carries: {{ alsoOnText() }}</p>
          }

          <div class="pt-2 space-y-2">
            @if (match.selectors.length > 1) {
              <div class="flex items-center gap-2">
                <label [attr.for]="selectorId" class="qt-text-xs flex-shrink-0">Selector</label>
                <select [id]="selectorId" class="qt-select qt-select-sm min-w-0 flex-1 font-mono" (change)="chooseSelector($event)">
                  @for (option of match.selectors; track option.selector) {
                    <option [value]="option.selector" [selected]="option.selector === selector()">{{ option.selector }}</option>
                  }
                </select>
              </div>
            }
            <div class="flex gap-2 flex-wrap">
              <button type="button" class="qt-button qt-button-primary qt-button-sm" (click)="writeCss()" [disabled]="!editor() || beginning()">{{ writeLabel() }}</button>
              @if (editor()) {
                <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="askCalliope()">Ask Calliope about this</button>
              }
              @if (canShowInGallery()) {
                <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="shownInGallery.emit(match.hook.className)">Show in the gallery</button>
              }
            </div>
            @if (!editor()) {
              <p class="qt-text-xs qt-text-muted">Open a draft in the Atelier to write CSS or change a token from here.</p>
            }
            @if (written(); as rule) {
              <p class="qt-text-xs qt-text-secondary" role="status">A rule for <span class="font-mono">{{ rule }}</span> waits in the Custom CSS section.</p>
            }
          </div>
        </section>
      } @else {
        <p class="qt-text-small">What you chose carries no hook, and nothing above it does either. Its tokens are below all the same.</p>
      }

      <section class="space-y-2" aria-label="Tokens that style it">
        <h3 class="qt-text-small font-medium">Tokens that style it ({{ report().mode }})</h3>
        <ng-container [ngTemplateOutlet]="groupList" [ngTemplateOutletContext]="{ groups: report().base }" />
      </section>

      @for (state of report().states; track state.state) {
        <details class="space-y-2">
          <summary class="qt-text-small font-medium cursor-pointer">{{ state.label }}</summary>
          <ng-container [ngTemplateOutlet]="groupList" [ngTemplateOutletContext]="{ groups: state.groups }" />
        </details>
      }

      @if (report().customRules.length > 0) {
        <section class="space-y-1" aria-label="Your own CSS that applies">
          <h3 class="qt-text-small font-medium">Your own CSS that applies</h3>
          <ul class="space-y-0.5">
            @for (rule of report().customRules; track $index) {
              <li class="qt-text-xs font-mono break-all">{{ rule.selector }}@if (rule.state) {<span class="qt-text-muted"> (on {{ rule.state }})</span>}</li>
            }
          </ul>
        </section>
      }

      <p class="qt-text-xs qt-text-muted">{{ footnote() }}</p>
    </aside>
  `,
})
export class InspectPanel implements OnInit {
  readonly report = input.required<InspectReport>();
  /** The open theme editor, or null: with none the panel offers no way to change anything. */
  readonly editor = input.required<EditorBridge | null>();
  readonly canShowInGallery = input(false);
  /** "Show in the gallery": the hook's class name. */
  readonly shownInGallery = output<string>();
  readonly closed = output<void>();

  private readonly serial = nextId++;
  protected readonly headingId = `qt-inspect-heading-${this.serial}`;
  protected readonly selectorId = `qt-inspect-selector-${this.serial}`;

  protected readonly selector = signal('');
  protected readonly beginning = signal(false);
  protected readonly written = signal<string | null>(null);
  protected readonly side = signal<Side>(sideAwayFromEditor() ?? 'right');
  protected readonly otherSide = computed<Side>(() => (this.side() === 'left' ? 'right' : 'left'));

  protected readonly statesText = computed(() => (this.report().match?.states ?? []).map((s) => s.label).join('; '));
  protected readonly alsoOnText = computed(() => (this.report().match?.alsoOn ?? []).map((h) => h.label).join(', '));
  protected readonly writeLabel = computed(() => {
    if (this.beginning()) return 'Beginning a stylesheet…';
    const editor = this.editor();
    return editor && !editor.hasStylesheet ? 'Begin a stylesheet and write CSS for this' : 'Write CSS for this';
  });
  protected readonly footnote = computed(() =>
    this.report().readsDraft
      ? `Values are those in force on the element; sources are the draft ${this.editor()?.draftName ?? ''}'s.`
      : 'Values are those in force on the element. Where each comes from is shown once a draft is open in the Atelier.',
  );

  protected readonly sourceText = sourceText;

  ngOnInit(): void {
    this.selector.set(this.report().match?.selector.selector ?? '');
  }

  protected valueOf(trace: TokenTrace): string {
    return this.report().computed[trace.property] ?? '';
  }

  protected colourOf(trace: TokenTrace): string | null {
    const value = this.valueOf(trace);
    return value && parseColor(value) ? value : null;
  }

  protected labelOf(trace: TokenTrace): string {
    return trace.token?.label ?? (trace.kind === 'primitive' ? `Primitive “${trace.name.slice(4)}”` : trace.name);
  }

  protected followsText(trace: TokenTrace): string {
    return trace.follows.map((step) => step.label).join(' → ');
  }

  protected chooseSelector(event: Event): void {
    this.selector.set((event.target as HTMLSelectElement).value);
  }

  protected goToToken(name: string): void {
    this.editor()?.goToToken(name);
    this.stepAside();
  }

  protected async writeCss(): Promise<void> {
    const editor = this.editor();
    if (!editor) return;
    if (!editor.hasStylesheet) {
      this.beginning.set(true);
      const begun = await editor.beginStylesheet();
      this.beginning.set(false);
      if (!begun) return;
    }
    editor.writeCss(this.selector());
    this.written.set(this.selector());
    this.stepAside();
  }

  protected askCalliope(): void {
    const editor = this.editor();
    if (!editor) return;
    editor.askCalliope(inspectHandOffText(this.report()));
    this.stepAside();
  }

  /** The editor may have just come to the front: step aside from it once it has. */
  private stepAside(): void {
    requestAnimationFrame(() => this.side.update((current) => sideAwayFromEditor() ?? current));
  }
}
