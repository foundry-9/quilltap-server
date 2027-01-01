import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';

import {
  FIELD_LABELS,
  normalizeGeneratedScenarios,
  type GeneratableField,
  type GeneratedPhysicalDescription,
} from '@/lib/ui/character/ai-wizard';
import { FIELD_HINT_KEYS, PROMPT_FIELD_HINTS, type PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints';
import { truncateText } from '@/lib/utils/truncate-text';

import { MarkdownView } from '../../../editor/markdown/markdown-view';
import { Icon } from '../../../ui/icon';
import { plainMarkdown } from '../../../ui/plain-markdown';
import { Spinner } from '../../../ui/spinner';
import { injectWorkspaceTabId } from '../../../workspace/workspace-tab';
import { dressQtapLinks } from '../../qtap-links/dress-qtap-links';
import { QtapLinks } from '../../qtap-links/qtap-links';
import { SourceNotes } from '../source-notes';
import { AiWizardStore } from './ai-wizard-store';
import { generatedFieldText } from './generated-preview';

/** The physical description's prompts as the opened review lists them. */
const PROMPTS: ReadonlyArray<{ field: keyof GeneratedPhysicalDescription; label: string }> = [
  { field: 'shortPrompt', label: 'Short' },
  { field: 'mediumPrompt', label: 'Medium' },
  { field: 'longPrompt', label: 'Long' },
  { field: 'completePrompt', label: 'Complete' },
];

/**
 * Step 4: ready, writing, and the review of what was written. Nothing is
 * written to the character here: `applied` is the operator's word to do it.
 */
@Component({
  selector: 'qt-ai-wizard-generation-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, MarkdownView, SourceNotes, Spinner],
  host: { class: 'block space-y-6' },
  template: `
    @if (wizard.progress().sourceNotes.length > 0) {
      <qt-source-notes [notes]="wizard.progress().sourceNotes" />
    }

    @if (wizard.generating()) {
      <div>
        <h3 class="qt-heading-4 qt-text mb-2">Generating Content...</h3>
        <p class="text-sm qt-text-secondary">Please wait while the AI generates your character content.</p>
      </div>

      <div class="qt-loading-state">
        <div class="flex flex-col items-center gap-4">
          <qt-spinner svgClass="w-12 h-12 qt-text-brand" />
          <p class="qt-text-secondary">{{ underWay() }}</p>
        </div>
      </div>

      <div class="space-y-2">
        @for (row of running(); track row.field) {
          <div class="rounded-lg border transition-all" [class]="row.look">
            <div class="flex items-center gap-3 p-3">
              @switch (row.state) {
                @case ('done') {
                  <qt-icon name="check" class="w-5 h-5 qt-text-success flex-shrink-0" />
                }
                @case ('failed') {
                  <qt-icon name="close" class="w-5 h-5 qt-text-destructive flex-shrink-0" />
                }
                @case ('current') {
                  <qt-spinner svgClass="w-5 h-5 qt-text-brand flex-shrink-0" />
                }
                @default {
                  <svg class="w-5 h-5 qt-text-secondary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="10" stroke-width="2" />
                  </svg>
                }
              }
              <div class="flex-1 min-w-0">
                <span class="font-medium" [class]="row.state === 'done' ? 'qt-text' : 'qt-text-secondary'">{{ labels[row.field] }}</span>
                @if (row.state === 'done' && row.snippet) {
                  <p class="text-xs qt-text-secondary mt-1 truncate">{{ row.snippet }}</p>
                }
                @if (row.error) {
                  <p class="text-xs qt-text-destructive mt-1">{{ row.error }}</p>
                }
              </div>
            </div>
          </div>
        }
      </div>
    } @else if (!wizard.generated()) {
      <div>
        <h3 class="qt-heading-4 qt-text mb-2">Ready to Generate</h3>
        <p class="text-sm qt-text-secondary">Click the button below to start generating content for your character.</p>
      </div>

      <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/20">
        <h4 class="font-medium qt-text mb-2">Fields to Generate</h4>
        <ul class="space-y-1">
          @for (field of wizard.selectedFields(); track field) {
            <li class="flex items-center gap-2 text-sm qt-text-secondary">
              <svg class="w-4 h-4 qt-text-secondary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="10" stroke-width="2" />
              </svg>
              <span>{{ labels[field] }}</span>
            </li>
          }
        </ul>
      </div>

      @if (wizard.error()) {
        <div class="qt-alert-error">{{ wizard.error() }}</div>
      }

      <button type="button" class="w-full qt-button-primary py-3" (click)="wizard.generate()">
        <span class="flex items-center justify-center gap-2">
          <qt-icon name="zap" class="w-5 h-5" />
          Generate Character Content
        </span>
      </button>
    } @else {
      <div>
        <h3 class="qt-heading-4 qt-text mb-2 flex items-center gap-2">
          <qt-icon name="check-circle" class="w-6 h-6 qt-text-success" />
          Generation Complete
        </h3>
        <p class="text-sm qt-text-secondary">Review the generated content below. Click on a field to expand it.</p>
      </div>

      @if (wizard.error()) {
        <div class="qt-alert-error">{{ wizard.error() }}</div>
      }

      <div class="space-y-2">
        @for (row of reviewed(); track row.field) {
          @let open = opened() === row.field;
          <div class="rounded-lg border transition-colors" [class]="row.look">
            <button type="button" class="w-full flex items-center justify-between p-3 text-left" (click)="opened.set(open ? null : row.field)">
              <div class="flex items-center gap-3">
                @if (row.text) {
                  <qt-icon name="check" class="w-5 h-5 qt-text-success" />
                } @else if (row.error) {
                  <qt-icon name="close" class="w-5 h-5 qt-text-destructive" />
                } @else {
                  <svg class="w-5 h-5 qt-text-secondary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="10" stroke-width="2" />
                  </svg>
                }
                <span class="font-medium qt-text">{{ labels[row.field] }}</span>
              </div>
              <qt-icon name="chevron-down" class="w-5 h-5 qt-text-secondary transition-transform" [class.rotate-180]="open" />
            </button>

            @if (open) {
              <div class="px-3 pb-3 border-t qt-border-default/50 pt-3">
                @if (row.error) {
                  <p class="text-sm qt-text-destructive">{{ row.error }}</p>
                } @else if (row.text) {
                  @if (row.example) {
                    <p class="text-xs qt-text-secondary">Written as: <em>{{ row.example }}</em></p>
                  }
                  @if (row.field === 'physicalDescription' && looks(); as pd) {
                    <div class="mt-2 space-y-3">
                      <div class="text-xs qt-text-secondary"><strong>Short prompt:</strong> {{ firstWords(pd.shortPrompt) }}...</div>
                      <div class="space-y-2 text-sm">
                        @for (prompt of prompts; track prompt.field) {
                          <div>
                            <strong class="qt-text">{{ prompt.label }} ({{ pd[prompt.field].length }} chars):</strong>
                            <p class="qt-text-secondary">{{ pd[prompt.field] }}</p>
                          </div>
                        }
                        <div>
                          <strong class="qt-text">Full Description:</strong>
                          <qt-markdown-view
                            class="prose prose-sm qt-prose-auto max-w-none mt-1"
                            [html]="fullDescription()"
                            (rendered)="dress($event)"
                          />
                        </div>
                      </div>
                    </div>
                  } @else if (row.field === 'scenarios') {
                    <div class="mt-2 space-y-2">
                      @for (scenario of scenarios(); track $index) {
                        <div class="text-sm">
                          <strong class="qt-text">{{ scenario.title }}</strong>
                          <p class="qt-text-secondary mt-0.5 whitespace-pre-wrap">{{ scenario.content }}</p>
                        </div>
                      }
                    </div>
                  } @else {
                    <div class="mt-2">
                      <div class="text-sm qt-text-secondary whitespace-pre-wrap">{{ row.text }}</div>
                    </div>
                  }
                } @else {
                  <p class="text-sm qt-text-secondary">No content generated</p>
                }
              </div>
            }
          </div>
        }
      </div>

      <button type="button" class="w-full qt-button-primary py-3" (click)="applied.emit()">
        <span class="flex items-center justify-center gap-2">
          <qt-icon name="check" class="w-5 h-5" />
          Apply to Character
        </span>
      </button>
    }
  `,
})
export class AiWizardGenerationStep {
  /** The operator has read it and wants it on the character. */
  readonly applied = output<void>();

  protected readonly wizard = inject(AiWizardStore);
  private readonly links = inject(QtapLinks);
  private readonly tabId = injectWorkspaceTabId();
  protected readonly labels = FIELD_LABELS;
  protected readonly prompts = PROMPTS;
  protected readonly opened = signal<GeneratableField | null>(null);

  protected readonly underWay = computed(() => {
    const fields = this.wizard.progress().inFlightFields;
    return fields.length > 0 ? `Generating ${fields.map((field) => FIELD_LABELS[field]).join(', ')}...` : 'Starting generation...';
  });

  protected readonly running = computed(() => {
    const { completedFields, inFlightFields, errors, snippets } = this.wizard.progress();
    return this.wizard.selectedFields().map((field) => {
      const error = errors[field];
      const state = completedFields.includes(field) ? 'done' : error ? 'failed' : inFlightFields.includes(field) ? 'current' : 'waiting';
      return { field, state, error, snippet: snippets[field], look: RUNNING_LOOK[state] };
    });
  });

  protected readonly reviewed = computed(() => {
    const generated = this.wizard.generated();
    const { errors } = this.wizard.progress();
    return this.wizard.selectedFields().map((field) => {
      const text = generatedFieldText(generated, field);
      const error = errors[field];
      const hintKey = FIELD_HINT_KEYS[field];
      const hint: PromptFieldHint | undefined = hintKey && PROMPT_FIELD_HINTS[hintKey];
      return {
        field,
        text,
        error,
        // The shared hint, to hold the text's form of address against.
        example: hint?.example,
        look: error
          ? 'qt-border-destructive/50 qt-bg-destructive/10'
          : text
            ? 'qt-border-success/50 qt-bg-success/10'
            : 'qt-border-default qt-bg-muted/20',
      };
    });
  });

  protected readonly looks = computed(() => this.wizard.generated()?.physicalDescription ?? null);
  protected readonly scenarios = computed(() => normalizeGeneratedScenarios(this.wizard.generated()?.scenarios));
  protected readonly fullDescription = plainMarkdown(() => this.looks()?.fullDescription ?? '');

  protected firstWords(prompt: string): string {
    return truncateText(prompt, 100, { ellipsis: '' });
  }

  protected dress(element: HTMLElement): void {
    dressQtapLinks(element, this.links, { tabId: this.tabId });
  }
}

const RUNNING_LOOK = {
  done: 'qt-border-success/50 qt-bg-success/10',
  failed: 'qt-border-destructive/50 qt-bg-destructive/10',
  current: 'qt-border-primary qt-bg-primary/5',
  waiting: 'qt-border-default qt-bg-muted/20',
} as const;
