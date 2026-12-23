import { ChangeDetectionStrategy, Component, computed, inject, input, output, type OnInit } from '@angular/core';

import type { SearchReplaceResult, SearchReplaceScope } from '@/lib/search-replace/types';
import { WIZARD_STEPS } from '@/lib/ui/search-replace/scoped-replace';

import { injectCharactersList } from '../../data/characters-list';
import { Autofocus } from '../../ui/autofocus';
import { WizardModal, type WizardPrimaryAction } from '../../ui/wizard-modal';
import { WizardStepIndicator } from '../../ui/wizard-step-indicator';
import { ScopedSearchReplace } from './scoped-search-replace';

/** The steps the indicator draws: the three a person moves through. */
const INDICATOR_STEPS = WIZARD_STEPS.slice(0, 3).map(({ id, title }) => ({ key: id, label: title }));

/**
 * Which text is looked in: the chat it was opened from, or every chat of one
 * character. The port of `ScopeSelectionStep`.
 */
@Component({
  selector: 'qt-search-replace-scope',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-6' },
  template: `
    @let scope = wizard.current().scope;
    <div>
      <h3 class="qt-text-section mb-2">Select Scope</h3>
      <p class="qt-text-secondary text-sm">Choose where to search and replace text.</p>
    </div>
    <div class="space-y-3">
      @if (currentChatId(); as chatId) {
        <label class="flex items-center p-4 rounded-lg border-2 cursor-pointer transition-colors" [class]="look(ofChat())">
          <input type="radio" name="scopeType" value="chat" class="mr-3" [checked]="ofChat()" (change)="wizard.set({ scope: { type: 'chat', chatId } })" />
          <div>
            <div class="font-medium qt-text-primary">Current Chat</div>
            <div class="text-sm qt-text-secondary">{{ chatTitle() || 'This conversation only' }}</div>
          </div>
        </label>
      }
      <label class="flex items-center p-4 rounded-lg border-2 cursor-pointer transition-colors" [class]="look(!ofChat())">
        <input type="radio" name="scopeType" value="character" class="mr-3" [checked]="!ofChat()" (change)="wizard.set({ scope: null })" />
        <div class="flex-1">
          <div class="font-medium qt-text-primary">All Chats for Character</div>
          <div class="text-sm qt-text-secondary">Search across all conversations with a specific character</div>
        </div>
      </label>
      @if (!ofChat()) {
        <div class="ml-8 mt-2">
          <select #choice aria-label="Character" class="qt-input w-full" [disabled]="characters.isLoading()" (change)="choose(choice.value)">
            <option value="" [selected]="!scope">Select a character...</option>
            @for (group of groups(); track group.label) {
              <optgroup [label]="group.label">
                @for (character of group.characters; track character.id) {
                  <option [value]="character.id" [selected]="scope?.type === 'character' && scope.characterId === character.id">{{ character.name }}</option>
                }
              </optgroup>
            }
          </select>
        </div>
      }
    </div>
    @if (characters.isLoading()) {
      <div class="text-sm qt-text-secondary">Loading...</div>
    }
  `,
})
export class SearchReplaceScopeStep {
  readonly currentChatId = input<string>();
  readonly chatTitle = input<string>();

  protected readonly wizard = inject(ScopedSearchReplace);
  protected readonly characters = injectCharactersList();
  protected readonly ofChat = computed(() => this.wizard.current().scope?.type === 'chat');
  /** Every character, those the operator plays included. */
  protected readonly groups = computed(() => {
    const all = this.characters.data() ?? [];
    return [
      { label: 'LLM Characters', characters: all.filter((c) => c.controlledBy !== 'user') },
      { label: 'Your Characters', characters: all.filter((c) => c.controlledBy === 'user') },
    ].filter((group) => group.characters.length > 0);
  });

  protected look(chosen: boolean): string {
    return chosen ? 'qt-border-primary qt-bg-primary/10' : 'qt-border-default qt-bg-default hover:qt-border-primary/50';
  }

  protected choose(characterId: string): void {
    this.wizard.set({ scope: characterId ? { type: 'character', characterId } : null });
  }
}

/**
 * Search & Replace in one chat, or in every chat and memory of one character:
 * the port of `SearchReplaceModal` and its steps
 * (`components/tools/search-replace/`). The Library's page, which goes over
 * everything, is `surfaces/search-replace/` and cannot be held to one chat.
 *
 * Mount it with `@if`: each opening starts over. With a `scope` the first
 * step is passed by, and Back leads to it.
 */
@Component({
  selector: 'qt-search-replace-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, SearchReplaceScopeStep, WizardModal, WizardStepIndicator],
  providers: [ScopedSearchReplace],
  host: { class: 'contents' },
  template: `
    @let state = wizard.current();
    <!-- A search is not work worth guarding: React's does not ask either. -->
    <qt-wizard-modal
      title="Search & Replace"
      maxWidth="xl"
      [busy]="state.executing"
      [dirty]="false"
      [done]="state.currentStep === 'results'"
      [showBack]="wizard.canGoBack()"
      [primary]="primary()"
      [noFooter]="state.currentStep === 'processing'"
      (back)="wizard.back()"
      (primaryClicked)="wizard.next()"
      (closed)="closed.emit()"
    >
      @if (wizard.stepIndex() < steps.length) {
        <qt-wizard-step-indicator [steps]="steps" [current]="wizard.stepIndex()" />
      }
      @switch (state.currentStep) {
        @case ('scope') {
          <qt-search-replace-scope [currentChatId]="currentChatId()" [chatTitle]="chatTitle()" />
        }
        @case ('search') {
          <div class="space-y-6">
            <div>
              <h3 class="qt-text-section mb-2">Search &amp; Replace</h3>
              <p class="qt-text-secondary text-sm">Enter the text you want to find and what to replace it with.</p>
            </div>
            <div>
              <label for="scoped-replace-find" class="qt-label block mb-2">Find</label>
              <input
                #find
                qtAutofocus
                id="scoped-replace-find"
                type="text"
                class="qt-input w-full"
                placeholder="Text to search for..."
                [value]="state.searchText"
                (input)="wizard.set({ searchText: find.value })"
              />
            </div>
            <div>
              <label for="scoped-replace-with" class="qt-label block mb-2">Replace with</label>
              <input
                #replace
                id="scoped-replace-with"
                type="text"
                class="qt-input w-full"
                placeholder="Replacement text (leave empty to delete)"
                [value]="state.replaceText"
                (input)="wizard.set({ replaceText: replace.value })"
              />
            </div>
            <div class="space-y-3">
              <label class="flex items-center gap-2 cursor-pointer">
                <input #messages type="checkbox" class="qt-checkbox" [checked]="state.includeMessages" (change)="wizard.set({ includeMessages: messages.checked })" />
                <span class="qt-text-primary">Include chat messages</span>
              </label>
              <label class="flex items-center gap-2 cursor-pointer">
                <input #memories type="checkbox" class="qt-checkbox" [checked]="state.includeMemories" (change)="wizard.set({ includeMemories: memories.checked })" />
                <span class="qt-text-primary">Include memories</span>
              </label>
            </div>
            <div class="p-4 rounded-lg qt-bg-muted/50">
              <div class="font-medium qt-text-primary mb-2">Preview</div>
              @if (!state.searchText.trim()) {
                <p class="text-sm qt-text-secondary">Enter search text to see matches</p>
              } @else if (state.loadingPreview) {
                <p class="text-sm qt-text-secondary">Searching...</p>
              } @else if (state.previewError) {
                <p class="text-sm qt-text-destructive">{{ state.previewError }}</p>
              } @else if (state.preview; as preview) {
                <div class="space-y-2 text-sm">
                  @if (total() === 0) {
                    <p class="qt-text-secondary">No matches found</p>
                  } @else {
                    @if (state.includeMessages) {
                      <div class="flex justify-between">
                        <span class="qt-text-secondary">Messages:</span>
                        <span class="qt-text-primary font-medium">{{ preview.messageMatches }} matches in {{ chats(preview.affectedChats) }}</span>
                      </div>
                    }
                    @if (state.includeMemories) {
                      <div class="flex justify-between">
                        <span class="qt-text-secondary">Memories:</span>
                        <span class="qt-text-primary font-medium">{{ matches(preview.memoryMatches) }}</span>
                      </div>
                    }
                    <div class="pt-2 border-t qt-border-default">
                      <div class="flex justify-between font-medium">
                        <span class="qt-text-primary">Total:</span>
                        <span class="qt-text-brand">{{ matches(total()) }}</span>
                      </div>
                    </div>
                  }
                </div>
              }
            </div>
          </div>
        }
        @case ('confirm') {
          <div class="space-y-6">
            <div>
              <h3 class="qt-text-section mb-2">Confirm Changes</h3>
              <p class="qt-text-secondary text-sm">Review the changes before proceeding.</p>
            </div>
            <div class="border qt-border-default rounded-lg p-4 qt-bg-default">
              <div class="space-y-3">
                <div>
                  <div class="text-sm qt-text-secondary">Find:</div>
                  <div class="font-mono qt-text-primary qt-bg-muted px-2 py-1 rounded mt-1">"{{ state.searchText }}"</div>
                </div>
                <div>
                  <div class="text-sm qt-text-secondary">Replace with:</div>
                  <div class="font-mono qt-text-primary qt-bg-muted px-2 py-1 rounded mt-1">
                    @if (state.replaceText) {"{{ state.replaceText }}"} @else {<span class="italic qt-text-secondary">(delete)</span>}
                  </div>
                </div>
              </div>
            </div>
            @if (state.preview; as preview) {
              <div class="p-4 rounded-lg qt-bg-muted/50">
                <div class="font-medium qt-text-primary mb-3">Changes to be made:</div>
                <div class="space-y-2 text-sm">
                  @if (preview.messageMatches > 0) {
                    <div class="flex justify-between">
                      <span class="qt-text-secondary">Messages to update:</span>
                      <span class="qt-text-primary font-medium">{{ preview.messageMatches }} in {{ chats(preview.affectedChats) }}</span>
                    </div>
                  }
                  @if (preview.memoryMatches > 0) {
                    <div class="flex justify-between">
                      <span class="qt-text-secondary">Memories to update:</span>
                      <span class="qt-text-primary font-medium">{{ preview.memoryMatches }}</span>
                    </div>
                  }
                  <div class="pt-2 border-t qt-border-default">
                    <div class="flex justify-between font-medium">
                      <span class="qt-text-primary">Total changes:</span>
                      <span class="qt-text-brand">{{ total() }}</span>
                    </div>
                  </div>
                </div>
              </div>
            }
            <div class="p-4 rounded-lg qt-bg-destructive/10 border qt-border-destructive/20">
              <div class="flex gap-3">
                <div class="qt-text-destructive text-xl">⚠️</div>
                <div>
                  <div class="font-medium qt-text-destructive mb-1">This action cannot be undone</div>
                  <p class="text-sm qt-text-destructive/80">
                    The changes will be applied immediately and permanently. Make sure you have reviewed the search and replace text carefully.
                  </p>
                </div>
              </div>
            </div>
            <label class="flex items-start gap-3 cursor-pointer">
              <input #sure type="checkbox" class="qt-checkbox mt-1" [checked]="state.confirmed" (change)="wizard.set({ confirmed: sure.checked })" />
              <span class="qt-text-primary">I understand that this action cannot be undone and want to proceed with the replacement.</span>
            </label>
          </div>
        }
        @case ('processing') {
          <div class="space-y-6 py-8">
            <div class="flex flex-col items-center justify-center">
              <div class="w-12 h-12 border-4 qt-border-primary/20 border-t-primary rounded-full animate-spin mb-6"></div>
              <h3 class="qt-text-section mb-2">Processing...</h3>
              <p class="qt-text-secondary text-sm text-center">{{ state.executionPhase || 'Please wait while changes are being applied.' }}</p>
            </div>
            <div class="text-center">
              <p class="text-xs qt-text-secondary">Do not close this window until the operation completes.</p>
            </div>
          </div>
        }
        @case ('results') {
          <div class="space-y-6 py-4">
            @if (state.error) {
              <div class="flex flex-col items-center justify-center">
                <div class="w-16 h-16 rounded-full qt-bg-destructive/10 flex items-center justify-center mb-4"><span class="text-2xl">❌</span></div>
                <h3 class="qt-text-destructive qt-text-section mb-2">Operation Failed</h3>
                <p class="qt-text-secondary text-sm text-center max-w-md">{{ state.error }}</p>
              </div>
            } @else if (state.result; as result) {
              @let updated = result.messagesUpdated + result.memoriesUpdated;
              @let warned = result.errors.length > 0;
              <div class="flex flex-col items-center justify-center">
                <div class="w-16 h-16 rounded-full flex items-center justify-center mb-4" [class]="warned ? 'qt-bg-warning/10' : 'qt-bg-success/10'">
                  <span class="text-2xl">{{ warned ? '⚠️' : '✅' }}</span>
                </div>
                <h3 class="qt-text-section mb-2">{{ warned ? 'Completed with Warnings' : 'Operation Complete' }}</h3>
                <p class="qt-text-secondary text-sm text-center">Successfully updated {{ updated }} {{ updated === 1 ? 'item' : 'items' }}.</p>
              </div>
              <div class="p-4 rounded-lg qt-bg-muted/50">
                <div class="space-y-2 text-sm">
                  @if (result.messagesUpdated > 0) {
                    <div class="flex justify-between">
                      <span class="qt-text-secondary">Messages updated:</span>
                      <span class="qt-text-primary font-medium">{{ result.messagesUpdated }} in {{ chats(result.chatsAffected) }}</span>
                    </div>
                  }
                  @if (result.memoriesUpdated > 0) {
                    <div class="flex justify-between">
                      <span class="qt-text-secondary">Memories updated:</span>
                      <span class="qt-text-primary font-medium">{{ result.memoriesUpdated }}</span>
                    </div>
                  }
                  <div class="pt-2 border-t qt-border-default">
                    <div class="flex justify-between font-medium">
                      <span class="qt-text-primary">Total:</span>
                      <span class="qt-text-brand">{{ updated }} updated</span>
                    </div>
                  </div>
                </div>
              </div>
              @if (warned) {
                <div class="p-4 rounded-lg qt-bg-destructive/10 border qt-border-destructive/20">
                  <div class="font-medium qt-text-destructive mb-2">Warnings ({{ result.errors.length }})</div>
                  <ul class="text-sm qt-text-destructive/80 space-y-1 list-disc list-inside">
                    @for (warning of result.errors; track $index) {
                      <li>{{ warning }}</li>
                    }
                  </ul>
                </div>
              }
            }
          </div>
        }
      }
    </qt-wizard-modal>
  `,
})
export class SearchReplaceModal implements OnInit {
  /** Where to look, when the opener knows: the wizard starts on the words. */
  readonly scope = input<SearchReplaceScope>();
  /** The chat it was opened from, offered as a scope. */
  readonly currentChatId = input<string>();
  readonly chatTitle = input<string>();

  readonly closed = output<void>();
  /** A replace ended: what it did, or null when it failed, which does not say that nothing was changed. */
  readonly finished = output<SearchReplaceResult | null>();

  protected readonly wizard = inject(ScopedSearchReplace);
  protected readonly steps = INDICATOR_STEPS;
  protected readonly primary = computed<WizardPrimaryAction>(() => {
    const confirming = this.wizard.current().currentStep === 'confirm';
    return { label: confirming ? 'Replace All' : 'Next', disabled: !this.wizard.canProceed(), guarded: confirming };
  });
  protected readonly total = computed(() => {
    const preview = this.wizard.current().preview;
    return (preview?.messageMatches ?? 0) + (preview?.memoryMatches ?? 0);
  });

  ngOnInit(): void {
    this.wizard.begin(this.scope(), (result) => this.finished.emit(result));
  }

  protected chats(count: number): string {
    return `${count} chat${count === 1 ? '' : 's'}`;
  }

  protected matches(count: number): string {
    return `${count} match${count === 1 ? '' : 'es'}`;
  }
}
