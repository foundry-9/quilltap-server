import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { CORE_STEPS, STEP_DISPLAY_NAMES, type AIImportStepName, type StepStatus } from '@/lib/ui/character/ai-import';

import { SourceNotes } from '../source-notes';
import { SummonStore } from './summon-store';

const MARKS: Record<StepStatus, { sign: string; look: string }> = {
  complete: { sign: '✓', look: 'qt-text-success' },
  error: { sign: '⚠', look: 'qt-text-warning' },
  in_progress: { sign: '●', look: 'qt-text-info animate-pulse' },
  pending: { sign: '○', look: 'qt-text-muted' },
  skipped: { sign: '○', look: 'qt-text-muted' },
};

/** Step 3, the run, step by step. */
@Component({
  selector: 'qt-summon-progress-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SourceNotes],
  host: { class: 'block space-y-4' },
  template: `
    @if (summon.generation().generating) {
      <p class="qt-text-muted text-sm">Generating character data... This may take a minute depending on source material length.</p>
    }

    @if (summon.generation().sourceNotes.length > 0) {
      <qt-source-notes [notes]="summon.generation().sourceNotes" />
    }

    <div class="space-y-2">
      @for (row of rows(); track row.name) {
        <div class="flex items-start gap-3 py-2">
          <span class="text-lg flex-shrink-0" [class]="row.mark.look">{{ row.mark.sign }}</span>
          <div class="flex-1 min-w-0">
            <span [class]="row.status === 'pending' ? 'qt-text-muted' : 'qt-text'">{{ row.label }}</span>
            @if (row.snippet) {
              <p class="qt-text-small qt-text-muted truncate">{{ row.snippet }}</p>
            }
            @if (row.error) {
              <p class="qt-text-small qt-text-warning">{{ row.error }}</p>
            }
          </div>
        </div>
      }
    </div>

    @if (summon.error(); as message) {
      <div class="qt-bg-destructive/10 qt-border-destructive border rounded-lg p-3 mt-4">
        <p class="qt-text-destructive text-sm">{{ message }}</p>
      </div>
    }
  `,
})
export class SummonProgressStep {
  protected readonly summon = inject(SummonStore);

  protected readonly rows = computed(() => {
    const { steps } = this.summon.generation();
    const names: AIImportStepName[] = CORE_STEPS.slice();
    if (steps.analyzing.status !== 'pending') names.unshift('analyzing');
    if (this.summon.includeMemories()) names.push('memories');
    if (this.summon.includeChats()) names.push('chats');
    if (steps.repair.status !== 'pending') names.push('repair');
    return names.map((name) => ({ name, label: STEP_DISPLAY_NAMES[name], mark: MARKS[steps[name].status], ...steps[name] }));
  });
}
