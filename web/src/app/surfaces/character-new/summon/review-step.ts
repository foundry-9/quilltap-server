import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { PROMPT_FIELD_HINTS, type PromptFieldHintKey } from '@/lib/ui/prompt-fields/field-hints';
import { truncateText } from '@/lib/utils/truncate-text';

import { SourceNotes } from '../source-notes';
import { SummonStore } from './summon-store';

/** What each step answered, as far as the review reads it. */
interface StepResults {
  character_basics?: Partial<Record<'name' | 'title' | 'identity' | 'description' | 'manifesto' | 'personality' | 'scenario', string>>;
  memories?: unknown[];
  chats?: { messages?: unknown[] };
  physical_descriptions?: unknown;
  pronouns?: { subject?: string; object?: string; possessive?: string };
  aliases?: string[];
  system_prompts?: Array<{ name?: string; content?: string }>;
  wardrobe_items?: Array<{ components?: string[] }>;
}

const STEP_NAMES: Record<string, string> = {
  character_basics: 'Character Basics',
  first_message: 'Dialogue',
  system_prompts: 'System Prompts',
  physical_descriptions: 'Appearance',
  wardrobe_items: 'Wardrobe',
  pronouns: 'Pronouns & Aliases',
  memories: 'Memories',
  chats: 'Example Chat',
};

/** The passages worth holding against their field's form of address. */
const PROSE = ['identity', 'description', 'manifesto', 'personality', 'scenario'] as const satisfies readonly PromptFieldHintKey[];

/**
 * Step 4: read what was made, then import it, save it to a file, add to the
 * material or start over. An import that failed is said here.
 */
@Component({
  selector: 'qt-summon-review-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SourceNotes],
  host: { class: 'block' },
  template: `
    @if (!results()) {
      <p class="qt-text-muted">No generated data available.</p>
    } @else if (summon.imported()?.success) {
      <div class="space-y-4">
        <div class="qt-bg-success/10 border qt-border-success/30 rounded-lg p-4">
          <h3 class="qt-heading-3 qt-text-success mb-2">Import Successful!</h3>
          <p class="qt-text"><strong>{{ basics()?.name }}</strong> has been imported successfully.{{ entities() }}</p>
          @if (warnings().length > 0) {
            <div class="mt-2">
              <p class="qt-text-small qt-text-muted">Warnings:</p>
              <ul class="list-disc list-inside qt-text-small qt-text-muted">
                @for (warning of warnings(); track $index) {
                  <li>{{ warning }}</li>
                }
              </ul>
            </div>
          }
        </div>
        <div class="flex gap-3">
          <button type="button" class="qt-button-primary" (click)="startOver.emit()">Import Another Character</button>
          <button type="button" class="qt-button-secondary" (click)="summon.export(basics()?.name)">Export as .qtap</button>
          @if (closable()) {
            <button type="button" class="qt-button-secondary" (click)="done.emit()">Done</button>
          }
        </div>
      </div>
    } @else {
      <div class="space-y-6">
        @if (summon.generation().resultNotes.length > 0) {
          <qt-source-notes [notes]="summon.generation().resultNotes" />
        }

        <div>
          <h3 class="qt-heading-3 mb-2">Character Summary</h3>
          <div class="qt-bg-muted rounded-lg p-4 space-y-2">
            <p class="qt-text"><strong>Name:</strong> {{ basics()?.name || 'Unknown' }}</p>
            @if (basics()?.title; as title) {
              <p class="qt-text"><strong>Title:</strong> {{ title }}</p>
            }
            @if (results()?.pronouns; as pronouns) {
              <p class="qt-text"><strong>Pronouns:</strong> {{ pronouns.subject }}/{{ pronouns.object }}/{{ pronouns.possessive }}</p>
            }
            @if (results()?.aliases?.length) {
              <p class="qt-text"><strong>Aliases:</strong> {{ results()?.aliases?.join(', ') }}</p>
            }
            @if (basics()?.description; as description) {
              <p class="qt-text-small qt-text-muted mt-2">{{ opening(description) }}</p>
            }
          </div>
        </div>

        @if (passages().length > 0) {
          <div>
            <h3 class="qt-heading-3 mb-2">Generated Wording</h3>
            <p class="qt-text-small qt-text-muted mb-2">
              Cast an eye over each passage before importing — the line beneath each title shows the form of address the field expects.
            </p>
            <div class="space-y-2">
              @for (passage of passages(); track $index) {
                <details class="qt-bg-muted rounded-lg px-3 py-2">
                  <summary class="cursor-pointer qt-text-small font-medium">{{ passage.label }}</summary>
                  @if (passage.example) {
                    <p class="text-xs qt-text-muted mt-1">Written as: <em>{{ passage.example }}</em></p>
                  }
                  <p class="qt-text-small mt-2 whitespace-pre-wrap">{{ passage.text }}</p>
                </details>
              }
            </div>
          </div>
        }

        <div>
          <h3 class="qt-heading-3 mb-2">Generated Content</h3>
          <div class="grid grid-cols-2 gap-2">
            @for (part of completed(); track part) {
              <div class="flex items-center gap-2 qt-text-success qt-text-small"><span>✓</span> {{ part }}</div>
            }
            @for (part of failed(); track part) {
              <div class="flex items-center gap-2 qt-text-warning qt-text-small"><span>⚠</span> {{ part }}</div>
            }
          </div>
        </div>

        <div class="flex gap-4 qt-text-small">
          @for (count of counts(); track count) {
            <span class="qt-text-muted">{{ count }}</span>
          }
        </div>

        @if (hasIssues()) {
          <div class="qt-bg-muted rounded-lg p-3">
            <p class="qt-text-small qt-text-warning mb-1">Some steps had issues (non-critical):</p>
            @for (issue of issues(); track issue) {
              <p class="qt-text-small qt-text-muted">{{ issue }}</p>
            }
          </div>
        }

        @if (summon.error(); as message) {
          <div role="alert" class="qt-bg-destructive/10 qt-border-destructive border rounded-lg p-3">
            <p class="qt-text-destructive text-sm">{{ message }}</p>
          </div>
        }

        <div class="flex gap-3 flex-wrap">
          <button type="button" class="qt-button-primary" [disabled]="summon.importing()" (click)="importAsked.emit()">
            {{ summon.importing() ? 'Importing...' : 'Import Character' }}
          </button>
          <button type="button" class="qt-button-secondary" [disabled]="summon.importing()" (click)="summon.export(basics()?.name)">Export as .qtap</button>
          <button type="button" class="qt-button-secondary" [disabled]="summon.importing()" (click)="summon.addMore()">Add More & Regenerate</button>
          <button type="button" class="qt-button-ghost" [disabled]="summon.importing()" (click)="startOver.emit()">Start Over</button>
        </div>
      </div>
    }
  `,
})
export class SummonReviewStep {
  /** There is a dialog to close, so Done is offered. */
  readonly closable = input(true);
  readonly importAsked = output<void>();
  readonly startOver = output<void>();
  readonly done = output<void>();

  protected readonly summon = inject(SummonStore);
  private readonly errors = computed(() => this.summon.generation().errors);

  protected readonly results = computed(() => {
    const { result, stepResults } = this.summon.generation();
    return result && stepResults ? (stepResults as StepResults) : null;
  });
  protected readonly basics = computed(() => this.results()?.character_basics);

  protected readonly warnings = computed(() => this.summon.imported()?.warnings ?? []);
  protected readonly entities = computed(() => {
    const count = this.summon.imported()?.importedCount ?? 0;
    return count > 1 ? ` (${count} entities imported)` : '';
  });

  protected readonly passages = computed(() => {
    const basics = this.basics();
    const prose = PROSE.flatMap((key) => {
      const text = basics?.[key];
      return text ? [{ label: PROMPT_FIELD_HINTS[key].label, example: PROMPT_FIELD_HINTS[key].example, text }] : [];
    });
    const prompts = (this.results()?.system_prompts ?? []).flatMap(({ name, content }) =>
      content
        ? [{ label: name ? `System Prompt: ${name}` : 'System Prompt', example: PROMPT_FIELD_HINTS.systemPrompt.example, text: content }]
        : [],
    );
    return prose.concat(prompts);
  });

  protected readonly completed = computed(() => {
    const results = this.results() ?? {};
    return Object.keys(STEP_NAMES).flatMap((key) => (!this.errors()[key] && key in results ? [STEP_NAMES[key]] : []));
  });
  protected readonly failed = computed(() => Object.keys(STEP_NAMES).flatMap((key) => (this.errors()[key] ? [STEP_NAMES[key]] : [])));

  protected readonly counts = computed(() => {
    const results = this.results();
    const counts: string[] = [];
    if (results?.physical_descriptions) counts.push('Physical descriptions: 5 variants');
    if (results?.system_prompts) counts.push(`System prompts: ${results.system_prompts.length}`);
    const wardrobe = results?.wardrobe_items ?? [];
    if (wardrobe.length > 0) {
      const outfits = wardrobe.filter((item) => item.components && item.components.length > 0).length;
      counts.push(`Wardrobe: ${wardrobe.length} item(s)${outfits > 0 ? `, ${outfits} outfit(s)` : ''}`);
    }
    if (results?.memories) counts.push(`Memories: ${results.memories.length}`);
    if (results?.chats?.messages) counts.push(`Chat messages: ${results.chats.messages.length}`);
    return counts;
  });

  protected readonly hasIssues = computed(() => Object.keys(this.errors()).length > 0);
  protected readonly issues = computed(() =>
    Object.entries(this.errors())
      .filter(([key]) => key !== '_fatal')
      .map(([key, error]) => `${STEP_NAMES[key] || key}: ${error}`),
  );

  protected opening(description: string): string {
    return truncateText(description, 200, { ellipsis: '...' });
  }
}
