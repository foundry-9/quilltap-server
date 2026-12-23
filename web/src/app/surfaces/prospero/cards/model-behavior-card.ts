import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import {
  PROJECT_SETTING_SAVES,
  disabledToolSummary,
  type Project,
  type ProjectSettingSave,
} from '@/lib/projects/project-page';

import { injectRoleplayTemplates } from '../../../data/profiles';
import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { NotPortedNotice, notPortedSentence } from '../../../workspace/doors';
import { takenChoice, triStateSetting, triStateValue } from '../taken-choice';

let nextModelBehaviorCardId = 0;

/**
 * How the models behave in a project's chats: agent mode, answer
 * confirmation, the roleplay template, the inline Brahma engine, the web
 * search provider and the tools a new chat starts without. Each is saved as it
 * is chosen. The port of `ModelBehaviorCard`
 * (`app/prospero/[id]/components/ModelBehaviorCard.tsx`).
 *
 * Three pieces are other lanes' (`web/port/L17/divergences.md`): the engine's
 * select (L23), the provider's select (L22) and the tool settings dialog (L6).
 */
@Component({
  selector: 'qt-project-model-behavior-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      title="Model Behavior"
      description="Agent mode, roleplay template, inline Brahma, web search & tool defaults"
      [open]="expanded()"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="cpu" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <div class="space-y-4">
          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 [id]="id + '-agent'" class="qt-label qt-text mb-1">Agent Mode</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              Default agent mode for chats in this project. Agent mode allows iterative tool use with self-correction.
            </p>
            <select
              #agent
              class="qt-input w-full max-w-xs"
              [attr.aria-labelledby]="id + '-agent'"
              (change)="chosen.emit(saves.agentMode(triStateSetting(takenChoice(agent, agentMode()))))"
            >
              <option value="inherit" [selected]="agentMode() === 'inherit'">Inherit from global/character</option>
              <option value="enabled" [selected]="agentMode() === 'enabled'">Enabled by default</option>
              <option value="disabled" [selected]="agentMode() === 'disabled'">Disabled by default</option>
            </select>
          </div>

          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 [id]="id + '-confirmation'" class="qt-label qt-text mb-1">Answer Confirmation</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              Vet looked-up answers in this project's chats against what the character actually knew this turn. On enables
              it for every chat here; individual chats may still overrule.
            </p>
            <select
              #confirmation
              class="qt-input w-full max-w-xs"
              [attr.aria-labelledby]="id + '-confirmation'"
              (change)="chooseConfirmation(takenChoice(confirmation, answerConfirmation()))"
            >
              <option value="inherit" [selected]="answerConfirmation() === 'inherit'">Inherit from global</option>
              <option value="ON" [selected]="answerConfirmation() === 'ON'">Enabled by default</option>
              <option value="OFF" [selected]="answerConfirmation() === 'OFF'">Disabled by default</option>
            </select>
          </div>

          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 [id]="id + '-template'" class="qt-label qt-text mb-1">Default Roleplay Template</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              The roleplay template applied to new chats started in this project. Leave on inherit to use your global
              default.
            </p>
            <select
              #template
              class="qt-input w-full max-w-xs"
              [attr.aria-labelledby]="id + '-template'"
              (change)="chosen.emit(saves.defaultRoleplayTemplate(takenChoice(template, templateId()) || null))"
            >
              <option value="" [selected]="templateId() === ''">Inherit from global default</option>
              @for (one of templates.data(); track one.id) {
                <option [value]="one.id" [selected]="templateId() === one.id">{{ one.name }}</option>
              }
            </select>
          </div>

          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 class="qt-label qt-text mb-1">Inline Brahma Engine</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              The connection profile Brahma consults on when summoned with <code>&#64;Brahma:</code> or
              <code>&#64;Brahma?</code> in this project's chats. Leave on inherit to use the engine named under Settings
              &rarr; Games &amp; Tools &rarr; Brahma Console.
            </p>
            <!-- Slot (L23): InlineBrahmaProfileSelect, inheritLabel "Inherit from global setting",
                 class "qt-input w-full max-w-xs", saved with saves.brahmaConnectionProfile. -->
            <p class="qt-text-small">{{ enginePending }}</p>
          </div>

          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 class="qt-label qt-text mb-1">Web Search Provider</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              The wire service the <code>search_web</code> tool sends its queries through in this project's chats. A chat
              may name its own; leave on inherit to use the one named under Settings &rarr; Games &amp; Tools &rarr; Web
              Search Provider. Should it lack a key or fail, the next in line is tried. A profile's native web search
              ignores this.
            </p>
            <!-- Slot (L22): WebSearchProviderSelect, inheritLabel "Inherit from global setting",
                 class "qt-input w-full max-w-xs", saved with saves.webSearchProvider. -->
            <p class="qt-text-small">{{ providerPending }}</p>
          </div>

          <div class="flex items-center justify-between p-3 rounded-lg qt-border qt-bg-surface">
            <div>
              <h4 class="qt-label qt-text">Default Tool Settings</h4>
              <p class="qt-text-xs qt-text-secondary">{{ toolSummary() }}</p>
            </div>
            <button
              type="button"
              class="qt-button qt-button-secondary qt-button-sm"
              (click)="notPorted.say('The tool settings dialog')"
            >
              Configure
            </button>
          </div>
        </div>
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class ProjectModelBehaviorCard {
  readonly project = input.required<Project>();
  readonly expanded = input(false);
  readonly toggled = output<void>();
  /** A setting was chosen: save it. */
  readonly chosen = output<ProjectSettingSave>();

  protected readonly id = `qt-project-model-behavior-${++nextModelBehaviorCardId}`;
  protected readonly notPorted = inject(NotPortedNotice);
  protected readonly saves = PROJECT_SETTING_SAVES;
  protected readonly takenChoice = takenChoice;
  protected readonly triStateSetting = triStateSetting;
  protected readonly enginePending = notPortedSentence('The engine picker');
  protected readonly providerPending = notPortedSentence('The provider picker');
  protected readonly templates = injectRoleplayTemplates<{ id: string; name: string }>();

  protected readonly agentMode = computed(() => triStateValue(this.project().defaultAgentModeEnabled));
  protected readonly answerConfirmation = computed(() => this.project().answerConfirmationOverride ?? 'inherit');
  protected readonly templateId = computed(() => this.project().defaultRoleplayTemplateId ?? '');
  protected readonly toolSummary = computed(() =>
    disabledToolSummary(
      this.project().defaultDisabledTools?.length ?? 0,
      this.project().defaultDisabledToolGroups?.length ?? 0,
    ),
  );

  protected chooseConfirmation(value: string): void {
    this.chosen.emit(PROJECT_SETTING_SAVES.answerConfirmation(value === 'inherit' ? null : (value as 'ON' | 'OFF')));
  }
}
