import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  EnvironmentInjector,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import { isProseTemplate } from '@/lib/punctuation-lint/prose-mode';

import { injectTextReplacementRules } from '../../data/text-replacement-rules';
import { injectMentionCharacterSource } from '../../editor/mentions/mention-source';
import { hostPlugins } from '../../editor/plugin-sets';
import { RichEditor, type EditorSubmit } from '../../editor/rich-editor';
import { TouchReturnSetting } from '../../editor/touch-return';
import { Icon } from '../../ui/icon';
import { Modal } from '../../ui/modal';
import { QuillAnimation } from '../../ui/quill-animation';
import { Spinner } from '../../ui/spinner';
import { ToastsClear } from '../../ui/toast-clearance';
import { ToastService } from '../../ui/toast.service';
import { Tooltip, TooltipContent } from '../../ui/tooltip';
import { shortcutKeys } from '../../workspace/shortcut';
import { ChatDocuments } from '../document/chat-documents';
import { TerminalMode } from '../terminal/terminal-mode';
import { injectDocReferenceSource, injectSlashCommandHost } from './composer-sources';
import { SalonDialogs } from './salon-dialogs';
import { SalonSession } from './salon-session';
import { SalonSlot } from './salon-slot';

/** The strip's words for a reply being written that this page holds no stream of. */
const RUN_ELSEWHERE = { stage: 'streaming', message: 'A reply is still being penned; it will take its place here when it is done.' };

const ACCEPTED_FILES =
  'image/jpeg,image/png,image/gif,image/webp,application/pdf,text/plain,text/markdown,text/csv';

/**
 * The composer, with its gutter tools and the Tools sheet a narrow chat has in
 * their place (`_narrow.css` chooses which is drawn). The words are the
 * editor's; what they are kept in while the composer is away is {@link
 * ComposerState}, which belongs to the chat.
 */
@Component({
  selector: 'qt-chat-composer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, NgTemplateOutlet, QuillAnimation, RichEditor, SalonSlot, Spinner, ToastsClear, Tooltip, TooltipContent],
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-composer" qtToastsClear>
      @if (!session.hasActiveCharacters()) {
        <div class="qt-alert qt-alert-warning flex items-center gap-3">
          <qt-icon name="alert-triangle" class="w-5 h-5 flex-shrink-0" />
          <div class="flex-1">
            <p class="font-medium text-sm">No characters in this chat</p>
            <p class="text-xs opacity-80 mt-0.5">Add a character to continue the conversation.</p>
          </div>
        </div>
      }

      <div class="qt-chat-composer-content">
        @if (session.tools.status(); as notice) {
          <div
            role="status"
            aria-live="polite"
            class="qt-alert flex items-center gap-2"
            [class.qt-alert-info]="notice.status === 'pending'"
            [class.qt-alert-success]="notice.status === 'success'"
            [class.qt-alert-error]="notice.status === 'error'"
          >
            @switch (notice.status) {
              @case ('pending') {
                <svg class="w-5 h-5 animate-spin flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
              }
              @case ('success') {
                <qt-icon name="check-circle" class="w-5 h-5 flex-shrink-0" />
              }
              @default {
                <qt-icon name="alert-circle" class="w-5 h-5 flex-shrink-0" />
              }
            }
            <span class="qt-label flex-1">{{ notice.message }}</span>
            <qt-tooltip content="Dismiss">
              <button type="button" class="qt-button-ghost flex-shrink-0 p-1" aria-label="Dismiss notice" (click)="session.tools.dismissStatus()">
                <qt-icon name="close" class="w-4 h-4" />
              </button>
            </qt-tooltip>
          </div>
        }

        @if (stage(); as status) {
          <div class="qt-chat-response-status" [attr.data-stage]="status.stage" role="status" aria-live="polite">
            <div class="qt-chat-response-status-icon">
              @if (status.stage === 'streaming' || status.stage === 'regenerating') {
                <qt-quill-animation size="sm" [label]="null" />
              } @else {
                <svg class="w-4 h-4 animate-pulse" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" opacity="0.3" />
                  <circle cx="12" cy="12" r="4" />
                </svg>
              }
            </div>
            <span class="qt-chat-response-status-text">{{ status.message }}</span>
          </div>
        }

        <qt-salon-slot piece="pending-informs" />
        <qt-salon-slot piece="raised-hand" />

        <div aria-live="polite">
          @if (factArmed()) {
            <div class="qt-chat-attachment-list mb-2">
              <div class="qt-chat-tool-result-chip">
                <qt-icon name="deus-ex-machina" class="qt-chat-attachment-chip-icon qt-chat-attachment-chip-icon-info" />
                <span class="qt-text">Deus Ex Machina: this line will be established as fact</span>
                <qt-tooltip content="Disarm Deus Ex Machina">
                  <button type="button" class="qt-chat-attachment-chip-remove" aria-label="Disarm Deus Ex Machina" (click)="factArmed.set(false)">
                    <qt-icon name="close" class="w-4 h-4" />
                  </button>
                </qt-tooltip>
              </div>
            </div>
          }
        </div>

        <div aria-live="polite">
          @if (state.pendingUploads().length > 0) {
            <div class="qt-chat-attachment-list mb-2">
              @for (upload of state.pendingUploads(); track upload.key) {
                <div class="qt-chat-attachment-chip">
                  <qt-spinner svgClass="qt-chat-attachment-chip-icon" aria-hidden="true" />
                  <span class="qt-text max-w-[150px] truncate">{{ upload.filename }}</span>
                  <span class="qt-text-secondary">In transit…</span>
                  <qt-tooltip content="Recall this upload">
                    <button type="button" class="qt-chat-attachment-chip-remove" [attr.aria-label]="'Cancel upload of ' + upload.filename" (click)="state.cancelUpload(upload.key)">
                      <qt-icon name="close" class="w-4 h-4" />
                    </button>
                  </qt-tooltip>
                </div>
              }
            </div>
          }
        </div>

        @if (state.attachedFiles().length > 0 || state.pendingToolResults().length > 0) {
          <div class="qt-chat-attachment-list mb-2">
            @for (file of state.attachedFiles(); track file.id) {
              <div class="qt-chat-attachment-chip">
                @if (file.mimeType.startsWith('image/')) {
                  <qt-icon name="image" class="qt-chat-attachment-chip-icon qt-chat-attachment-chip-icon-success" />
                } @else {
                  <qt-icon name="file" class="qt-chat-attachment-chip-icon qt-chat-attachment-chip-icon-info" />
                }
                <span class="qt-text max-w-[150px] truncate">{{ file.filename }}</span>
                <qt-tooltip content="Remove attachment">
                  <button type="button" class="qt-chat-attachment-chip-remove" [attr.aria-label]="'Remove attachment ' + file.filename" (click)="state.removeAttachment(file.id)">
                    <qt-icon name="close" class="w-4 h-4" />
                  </button>
                </qt-tooltip>
              </div>
            }
            @for (result of state.pendingToolResults(); track result.id) {
              <div class="qt-chat-tool-result-chip group relative">
                <qt-tooltip interactive class="gap-2 min-w-0">
                  <span class="text-base leading-none">{{ result.icon }}</span>
                  <span class="qt-text max-w-[200px] truncate">{{ result.summary }}</span>
                  <ng-template qtTooltipContent>
                    <div class="qt-tooltip-body whitespace-pre-wrap">{{ result.requestPrompt + '\\n\\n' + result.formattedResult }}</div>
                  </ng-template>
                </qt-tooltip>
                <qt-tooltip content="Remove tool result">
                  <button type="button" class="qt-chat-attachment-chip-remove" [attr.aria-label]="'Remove tool result ' + result.summary" (click)="state.removePendingToolResult(result.id)">
                    <qt-icon name="close" class="w-4 h-4" />
                  </button>
                </qt-tooltip>
              </div>
            }
          </div>
        }

        @if (session.documentEditingMode()) {
          <qt-salon-slot piece="formatting-toolbar" [with]="{ disabled: shut(), editor: editor.editor(), source: sourceArea()?.nativeElement ?? null }" />
        }

        <form class="qt-chat-composer-inner" (submit)="submit($event)">
          <input #files type="file" class="hidden" aria-label="Attach file" tabindex="-1" [accept]="acceptedFiles" (change)="fileChosen(files)" />

          @if (session.speakingSeat()?.character) {
            <div class="qt-chat-composer-speaking-as">
              <qt-salon-slot piece="speaking-as" [with]="{ factArmed: factArmed(), disabled: shut(), toggleFact: toggleFact }" />
            </div>
          }

          <div class="qt-chat-toolbar-row">
            <div class="qt-composer-gutter-column">
              <ng-container [ngTemplateOutlet]="gutter" [ngTemplateOutletContext]="{ $implicit: stay }" />
            </div>
            <ng-container [ngTemplateOutlet]="toolbar" [ngTemplateOutletContext]="{ $implicit: stay }" />
          </div>

          <!-- No tooltip: its anchor would keep a gap in the row while the button is hidden in a wide chat. -->
          <button
            type="button"
            class="qt-narrow-composer-tools-button"
            aria-label="Tools"
            title="Tools"
            aria-haspopup="dialog"
            [attr.aria-expanded]="sheetOpen()"
            (click)="sheetOpen.set(!sheetOpen())"
          >
            <qt-icon name="wrench" class="w-5 h-5" />
          </button>

          @if (state.showSource()) {
            <textarea
              #source
              class="qt-chat-composer-input qt-source-mode-textarea"
              aria-label="Message (Markdown source)"
              style="line-height: 1.5"
              [value]="state.sourceText()"
              [disabled]="shut()"
              (input)="sourceEdited(source.value)"
            ></textarea>
          }
          <!-- The editor stays, hidden, in source view: its undo history with it. -->
          <div
            class="flex-1 min-w-0 self-stretch"
            [class.qt-chat-composer-established-fact]="factArmed()"
            [style.display]="state.showSource() ? 'none' : null"
          >
            <qt-rich-editor
              #editor
              surfaceClass="qt-chat-composer-input"
              ariaLabel="Message"
              [enterMode]="session.documentEditingMode() ? 'composition' : 'chat'"
              [touchReturn]="touchReturn()"
              [value]="state.seed()"
              [placeholder]="placeholder()"
              [disabled]="shut()"
              [spellcheck]="session.settings()?.composerSpellcheck ?? true"
              [plugins]="plugins"
              (changed)="edited(editor, $event)"
              (submitted)="submitted($event)"
              (imagePaste)="state.attachPasted($event)"
            />
          </div>

          <div class="qt-chat-composer-actions">
            <qt-tooltip [content]="sendTip()">
              <button type="submit" class="qt-chat-composer-send" [disabled]="!canSend()" [attr.aria-label]="factArmed() ? 'Send as established fact' : 'Send message'">
                <qt-icon name="send" class="w-5 h-5" />
              </button>
            </qt-tooltip>
            <qt-tooltip [content]="handTip()">
              <button
                type="button"
                class="qt-chat-composer-send qt-chat-interrupt-button"
                [class.qt-chat-interrupt-button-raised]="streams.handRaised()"
                [disabled]="!streams.responding() || !canRaiseHand() || streams.stopping()"
                [attr.aria-pressed]="streams.handRaised()"
                [attr.aria-label]="streams.handRaised() ? 'Lower your hand' : 'Raise your hand to interrupt'"
                (click)="streams.toggleRaisedHand()"
              >
                <qt-icon name="hand-raised" class="w-5 h-5" />
              </button>
            </qt-tooltip>
            <qt-tooltip [content]="stopTip()">
              <button type="button" class="qt-chat-composer-send qt-chat-stop-button" aria-label="Stop" [disabled]="!streams.stoppable() || streams.stopping()" (click)="streams.stop()">
                <qt-icon name="stop-sign" class="w-5 h-5" />
              </button>
            </qt-tooltip>
          </div>
        </form>
      </div>
    </div>

    <qt-modal
      [open]="sheetOpen()"
      title="Tools"
      subtitle="Every implement of the composer, within reach of a thumb."
      [showCloseButton]="true"
      maxWidth="full"
      [dirty]="false"
      dialogClass="qt-narrow-composer-tools-sheet"
      bodyClass="qt-dialog-body-default"
      (closed)="sheetOpen.set(false)"
    >
      @if (sheetOpen()) {
        <div class="flex items-start gap-4">
          @if (session.speakingSeat()?.character) {
            <div class="flex flex-shrink-0" style="height: 6rem">
              <qt-salon-slot piece="speaking-as" [with]="{ factArmed: factArmed(), disabled: shut(), toggleFact: toggleFactFromSheet }" />
            </div>
          }
          <div class="flex flex-col gap-3 min-w-0">
            <ng-container [ngTemplateOutlet]="gutter" [ngTemplateOutletContext]="{ $implicit: closeSheet }" />
            <ng-container [ngTemplateOutlet]="toolbar" [ngTemplateOutletContext]="{ $implicit: closeSheet }" />
          </div>
        </div>
      }
    </qt-modal>

    <!-- The tools at the message box, drawn beside it and in the sheet. A choice in the sheet closes it first. -->
    <ng-template #gutter let-chosen>
      <div class="qt-composer-gutter-tools">
        <qt-tooltip content="Insert announcement">
          <button type="button" class="qt-composer-gutter-button" aria-label="Insert announcement" [disabled]="shut()" (click)="chosen(); dialogs.open('insert-announcement')">
            <qt-icon name="megaphone" class="w-5 h-5" />
          </button>
        </qt-tooltip>
        <qt-tooltip content="Post a letter">
          <button type="button" class="qt-composer-gutter-button" aria-label="Post a letter" [disabled]="shut()" (click)="chosen(); dialogs.open('compose-mail')">
            <qt-icon name="mail" class="w-5 h-5" />
          </button>
        </qt-tooltip>
        <qt-tooltip content="Attach file from library">
          <button type="button" class="qt-composer-gutter-button" aria-label="Attach file from library" [disabled]="shut()" (click)="chosen(); session.libraryPickerOpen.set(true)">
            <qt-icon name="file-plus" class="w-5 h-5" />
          </button>
        </qt-tooltip>
        <qt-tooltip content="Generate image">
          <button type="button" class="qt-composer-gutter-button" aria-label="Generate image" [disabled]="shut()" (click)="chosen(); session.generateImageOpen.set(true)">
            <qt-icon name="camera" class="w-5 h-5" />
          </button>
        </qt-tooltip>
        <qt-tooltip content="Attach file">
          <button type="button" class="qt-composer-gutter-button" aria-label="Attach file" [disabled]="shut() || state.uploading()" (click)="chosen(); chooseFile()">
            @if (state.uploading()) {
              <svg class="w-5 h-5 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            } @else {
              <qt-icon name="paperclip" class="w-5 h-5" />
            }
          </button>
        </qt-tooltip>
        <div class="qt-composer-gutter-rng"><qt-salon-slot piece="dice" [with]="{ disabled: shut(), chosen }" /></div>
        @if (slash.context.customToolsAvailable) {
          <qt-salon-slot piece="custom-tools-button" [with]="{ disabled: shut(), chosen }" />
        }
        <qt-tooltip content="Inform the cast">
          <button type="button" class="qt-composer-gutter-button" aria-label="Inform the cast" [disabled]="shut()" (click)="chosen(); dialogs.open('inform')">
            <qt-icon name="info" class="w-5 h-5" />
          </button>
        </qt-tooltip>
      </div>
    </ng-template>

    <ng-template #toolbar let-chosen>
      <div class="qt-chat-toolbar">
        <qt-tooltip [content]="modeTip()">
          <button
            type="button"
            class="qt-chat-toolbar-button"
            [class.qt-chat-toolbar-button-active]="session.documentEditingMode()"
            [attr.aria-label]="session.documentEditingMode() ? 'Switch to chat mode' : 'Switch to composition mode'"
            [attr.aria-pressed]="session.documentEditingMode()"
            (click)="chosen(); session.toggleDocumentEditingMode()"
          >
            <qt-icon name="file" class="w-5 h-5" />
          </button>
        </qt-tooltip>
        <qt-tooltip [content]="documentOpen() ? 'Open another document' : 'Open document (' + keys('salon.toggle-document') + ')'">
          <button type="button" class="qt-chat-toolbar-button qt-doc-open-button" [attr.aria-label]="documentOpen() ? 'Open another document' : 'Open document'" (click)="chosen(); dialogs.open('document-picker')">
            <qt-icon name="pencil" class="w-5 h-5" />
          </button>
        </qt-tooltip>
        @if (terminal.terminalMode() === 'normal') {
          <qt-tooltip [content]="'Open terminal (' + keys('salon.toggle-terminal') + ')'">
            <button type="button" class="qt-chat-toolbar-button" aria-label="Open terminal" (click)="chosen(); terminal.requestOpen()">
              <qt-icon name="code" class="w-5 h-5" />
            </button>
          </qt-tooltip>
        }
      </div>
    </ng-template>
  `,
})
export class ChatComposer {
  protected readonly session = inject(SalonSession);
  protected readonly state = this.session.composer;
  protected readonly streams = this.session.streams;
  protected readonly dialogs = inject(SalonDialogs);
  protected readonly terminal = inject(TerminalMode);
  private readonly documents = inject(ChatDocuments, { optional: true });
  protected readonly documentOpen = computed(() => (this.documents?.documentMode() ?? 'normal') !== 'normal');
  private readonly toasts = inject(ToastService);
  private readonly changes = inject(ChangeDetectorRef);

  protected readonly acceptedFiles = ACCEPTED_FILES;
  protected readonly keys = shortcutKeys;
  protected readonly touchReturn = inject(TouchReturnSetting).touchReturn;

  private readonly files = viewChild.required<ElementRef<HTMLInputElement>>('files');
  private readonly editor = viewChild(RichEditor);
  protected readonly sourceArea = viewChild<ElementRef<HTMLTextAreaElement>>('source');

  protected readonly factArmed = this.state.factArmed;
  protected readonly sheetOpen = signal(false);

  /** A send, or a line being re-rolled, holds the composer shut; an answer still arriving does not. */
  private readonly locked = computed(() => this.streams.sending() || this.session.regeneration.running());
  protected readonly shut = computed(() => this.locked() || !this.session.hasActiveCharacters());
  /** Enter and the button ask the same question (#172). */
  private readonly sendBlocked = computed(() => this.streams.responding() || (this.streams.inFlight() && !this.streams.closing()));
  private readonly hasSomething = computed(
    () => this.state.hasContent() || this.state.attachedFiles().length > 0 || this.state.pendingToolResults().length > 0,
  );
  protected readonly canSend = computed(() => !this.shut() && !this.sendBlocked() && !this.state.uploading() && this.hasSomething());
  /** A re-roll owns the strip while it runs; nothing else can be answering. */
  protected readonly stage = computed(
    () => this.session.regeneration.status() ?? this.streams.responseStatus() ?? (this.streams.runElsewhere() ? RUN_ELSEWHERE : null),
  );
  /** Somebody could be asked to yield: more than one character, in a chat that waits for the operator. */
  protected readonly canRaiseHand = computed(() => !this.session.isSingleCharacterChat() && !this.session.isAutonomousRoom());

  protected readonly placeholder = computed(() =>
    !this.session.hasActiveCharacters()
      ? 'Add a character to start chatting...'
      : this.state.attachedFiles().length > 0
        ? 'Add a message (optional)...'
        : '',
  );
  protected readonly sendTip = computed(() =>
    !this.session.hasActiveCharacters()
      ? 'Add a character to start chatting'
      : this.streams.responding()
        ? 'Generating...'
        : this.state.uploading()
          ? 'Waiting for your attachment to arrive…'
          : this.factArmed()
            ? 'Send as established fact'
            : (this.session.sendCue() ?? 'Send message'),
  );
  protected readonly handTip = computed(() =>
    !this.streams.responding()
      ? 'Raise your hand (while someone is speaking)'
      : !this.canRaiseHand()
        ? 'Only one character is present — the floor returns to you after this reply'
        : this.streams.handRaised()
          ? 'Hand raised — the next speaker will be asked to yield. Click to lower it.'
          : 'Raise your hand — the next speaker may yield the floor to you',
  );
  protected readonly stopTip = computed(() =>
    this.streams.stopping()
      ? 'Stopping…'
      : this.session.regeneration.running()
        ? 'Stop — give up the new version and keep the line as it was'
        : this.streams.responding()
          ? 'Stop — cut the reply off here and take the floor'
          : 'Stop (while someone is speaking)',
  );
  protected readonly modeTip = computed(
    () =>
      (this.session.documentEditingMode()
        ? `Switch to chat mode (${shortcutKeys('composer.send')} to send)`
        : `Switch to composition mode (${shortcutKeys('composer.send-composition')} to send)`) +
      ` · ${shortcutKeys('composer.send-fact')} sends as established fact`,
  );

  protected readonly stay = (): void => {};
  protected readonly closeSheet = (): void => this.sheetOpen.set(false);
  protected readonly toggleFact = (): void => {
    if (!this.factArmed() && !this.state.text().trim() && this.state.attachedFiles().length > 0) {
      this.toasts.info('A fact must be written down — attachments alone cannot be established.');
      return;
    }
    this.factArmed.update((armed) => !armed);
  };
  protected readonly toggleFactFromSheet = (): void => {
    this.closeSheet();
    this.toggleFact();
  };

  protected readonly slash = injectSlashCommandHost(
    {
      attach: () => this.chooseFile(),
      library: () => this.session.libraryPickerOpen.set(true),
      image: () => this.session.generateImageOpen.set(true),
      announce: () => void this.dialogs.open('insert-announcement'),
      mail: () => void this.dialogs.open('compose-mail'),
      inform: () => void this.dialogs.open('inform'),
      deus: () => this.toggleFact(),
    },
    {
      openRunTool: (toolId) => void this.dialogs.open('run-tool', { toolId: toolId ?? null }),
      openCustomTool: (tool) => void this.dialogs.open('custom-tool', { tool: tool ?? null }),
    },
  );

  private readonly mentionSource = injectMentionCharacterSource();
  private readonly docReferences = injectDocReferenceSource();
  private readonly replacements = injectTextReplacementRules();
  /** The composer's plugins, in order (`hostPlugins`); every option is read as a person types. */
  protected readonly plugins = hostPlugins({
    injector: inject(EnvironmentInjector),
    emoji: () => this.session.settings()?.composerEmoji ?? true,
    unicode: () => this.session.settings()?.composerUnicode ?? true,
    mentions: {
      source: () => this.mentionSource,
      priorityCharacterIds: () =>
        (this.session.chat()?.participants ?? [])
          .filter((p) => p.status !== 'removed' && p.character?.id)
          .map((p) => p.character!.id),
    },
    slashCommands: () => ((this.session.settings()?.composerSlashCommands ?? true) ? this.slash : null),
    docReferences: () => ((this.session.settings()?.composerDocReferences ?? true) ? this.docReferences : null),
    smartTypography: () => {
      const settings = this.session.settings()?.smartTypographySettings;
      return { dashes: settings?.dashes ?? true, ellipsis: settings?.ellipsis ?? true };
    },
    textReplacements: () =>
      (this.session.settings()?.textReplacementsEnabled ?? true) ? this.replacements.compiled() : null,
    punctuationLint: () => ({
      enabled: this.session.settings()?.smartTypographySettings?.punctuationWarnings ?? true,
      proseMode: isProseTemplate(this.session.template()),
    }),
  });

  constructor() {
    effect(() => {
      const editor = this.editor();
      if (editor) untracked(() => this.state.editorIs(editor));
    });
    // Taken away while the chat stays (the last seat released): the words are kept, and the draft saved.
    inject(DestroyRef).onDestroy(() => this.state.composerGone());
  }

  protected edited(editor: RichEditor, hasContent: boolean): void {
    this.lightSend(() => this.state.edited(editor, hasContent));
  }

  protected sourceEdited(text: string): void {
    this.lightSend(() => this.state.sourceEdited(text));
  }

  /**
   * Draws Send lit or dimmed in the same breath as the keystroke that made it
   * so. Left to the next frame, a click that follows the letter at once would
   * fall on a button still disabled, and be lost. Other keystrokes draw nothing.
   */
  private lightSend(edit: () => void): void {
    const before = this.state.hasContent();
    edit();
    if (this.state.hasContent() !== before) this.changes.detectChanges();
  }

  /** The editor's own send key. It is refused aloud while the room is speaking (and, by the session, while a file is on its way up); the button is only dimmed. */
  protected submitted({ establishedFact }: EditorSubmit): void {
    if (this.locked()) return;
    if (this.sendBlocked()) {
      this.toasts.info('One moment — the room is still speaking. Your remark waits in the composer.');
      if (establishedFact && this.state.text().trim()) this.factArmed.set(true);
      return;
    }
    if (establishedFact && !this.state.text().trim()) {
      this.toasts.info('A fact must be written down — there is nothing here to establish.');
      return;
    }
    this.session.sendComposer(!!establishedFact);
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.shut() || this.sendBlocked()) return;
    this.session.sendComposer(false);
  }

  protected chooseFile(): void {
    this.files().nativeElement.click();
  }

  protected async fileChosen(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    await this.state.attachChosen(file);
    // Cleared, so choosing the same file again is a change (#179).
    input.value = '';
  }
}
