import { Injectable, computed, inject, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { MessageDeleteConfirmationResponse, MessageDeletedResponse } from '@/lib/api/contract/responses/messages';
import type { EditedMessageMemorySourceKind, MessageEditImpact } from '@/lib/schemas/message-edit-impact.types';
import type { MemoryCascadeAction } from '@/lib/schemas/settings.types';
import { cascadeChoicePatch, savedCascadeChoice, type LineAct } from '@/lib/settings/memory-cascade';
import { canResendMessage } from '@/lib/ui/salon/resend-target';
import type { Message } from '@/lib/ui/salon/types';

import { injectChatSettings, injectChatSettingsMutation } from '../../data/chat-settings';
import { askDeleteMessage, deleteMessageWithMemories, readEditImpact, saveMessageEdit } from '../../data/salon-turn';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { SalonChatData } from './chat-data';
import type { Submission } from './turn-streams';

/** The open editor's check of what the edit disturbs. */
export interface EditImpactState {
  messageId: string;
  status: 'loading' | 'ready' | 'error';
  impact: MessageEditImpact | null;
}

/** A delete or a regenerate that has to ask what becomes of the memories. */
export interface MemoryCascadeQuestion {
  act: LineAct;
  messageId: string;
  /** The whole turn's. */
  memoryCount: number;
  /** Those of them that belong to other lines of the turn. */
  memoryCountBeyondLine: number;
  /** The saved choice that was not followed without asking. */
  savedAction: MemoryCascadeAction | null;
  memorySource: EditedMessageMemorySourceKind | null;
  /** Whether anything of the turn would be left to draw fresh memories from. */
  rereadable: boolean;
  isSwipeGroup: boolean;
  swipeCount?: number;
  /** Do what was asked about, by the person's answer. Resolves once it is done or under way, with the question the server asks instead if it does. */
  carryOut: (question: MemoryCascadeQuestion, action: MemoryCascadeAction) => Promise<MemoryCascadeQuestion | null>;
}

/** The server's question, as the dialog shows it. */
export function questionAbout(
  act: LineAct,
  messageId: string,
  asked: MessageDeleteConfirmationResponse,
  carryOut: MemoryCascadeQuestion['carryOut'],
): MemoryCascadeQuestion {
  return {
    act,
    messageId,
    carryOut,
    memoryCount: asked.memoryCount,
    memoryCountBeyondLine: asked.memoryCountBeyondLine,
    savedAction: asked.savedAction,
    memorySource: asked.memorySource,
    rereadable: asked.rereadable,
    isSwipeGroup: asked.isSwipeGroup,
    swipeCount: Array.isArray(asked.messageIds) ? asked.messageIds.length : undefined,
  };
}

/** What the actions ask of the page around the transcript. */
export interface MessageActionHost {
  /** Put a line back in the composer to be sent again, keeping any words already there below it. */
  returnToComposer: (line: Pick<Submission, 'text' | 'attachedFiles' | 'establishedFact'>) => void;
  focusComposer: () => void;
  /** Bring the row after a deleted one into view, or the end when there is none. */
  scrollAfterDelete: (nextMessageId: string | null) => void;
}

/** The transcript without a deleted line, and without the rest of its swipe group. */
function withoutDeleted(messages: Message[], messageId: string): Message[] {
  const groupId = messages.find((m) => m.id === messageId)?.swipeGroupId;
  return messages.filter((m) => (groupId ? m.swipeGroupId !== groupId : m.id !== messageId));
}

/**
 * What a person does to a line already in the transcript: edit, delete, resend,
 * copy, view its source.
 *
 * Nothing a person has typed is lost or doubled (`v5-0-cutover.md` §9, L3):
 * opening another line's editor over unsaved words asks first; words typed while
 * a save is in flight stay in the editor; Resend keeps what was already in the
 * composer, and deletes the old line even when memories hang on it.
 */
@Injectable()
export class MessageActions {
  private readonly data = inject(SalonChatData);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly settings = injectChatSettings();
  private readonly settingsWriter = injectChatSettingsMutation();
  private host!: MessageActionHost;

  readonly editingId = signal<string | null>(null);
  readonly editContent = signal('');
  readonly editImpact = signal<EditImpactState | null>(null);
  /** Retire the memories the old words formed, and draw fresh ones, on save. */
  readonly regenerateMemories = signal(true);
  readonly sourceViews = signal<ReadonlySet<string>>(new Set());
  readonly memoryQuestion = signal<MemoryCascadeQuestion | null>(null);
  /** The questions whose answer is being carried out; one that was left stays until its request answers. */
  private readonly answering = signal<ReadonlySet<MemoryCascadeQuestion>>(new Set());
  /** The answer to the open {@link memoryQuestion} is being carried out. */
  readonly answeringMemoryQuestion = computed(() => {
    const question = this.memoryQuestion();
    return question !== null && this.answering().has(question);
  });
  /** The words the open editor began with. */
  private original = '';

  connect(host: MessageActionHost): void {
    this.host = host;
  }

  async startEdit(message: Message): Promise<void> {
    if (this.editingId() === message.id) return;
    if (this.editingId() && this.editContent() !== this.original) {
      const discard = await this.dialogs.confirm({
        body: 'Another line is open with words you have not saved. Discard them?',
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        tone: 'danger',
      });
      if (!discard) return;
    }
    this.original = message.content;
    this.editingId.set(message.id);
    this.editContent.set(message.content);
    this.regenerateMemories.set(true);
    this.editImpact.set({ messageId: message.id, status: 'loading', impact: null });
    const settle = (status: 'ready' | 'error', impact: MessageEditImpact | null) =>
      this.editImpact.update((open) => (open?.messageId === message.id ? { messageId: message.id, status, impact } : open));
    try {
      settle('ready', await readEditImpact(message.id));
    } catch {
      // The edit still works; what it disturbs just cannot be said.
      settle('error', null);
    }
  }

  cancelEdit(): void {
    this.editingId.set(null);
    this.editContent.set('');
    this.editImpact.set(null);
  }

  async saveEdit(messageId: string): Promise<void> {
    const open = this.editImpact();
    const impact = open?.messageId === messageId ? open.impact : null;
    const regenerateMemories = !!impact?.canRegenerateMemories && this.regenerateMemories();
    const content = this.editContent();
    try {
      const saved = await saveMessageEdit(messageId, { content, regenerateMemories });
      const text = saved.message?.content ?? content;
      // The server's HTML was made from the old words.
      this.data.patchMessage(messageId, { content: text, renderedHtml: null });
      if (this.editingId() === messageId) {
        // Words typed since Save was pressed are not saved: the editor stays open on them.
        if (this.editContent() === content) this.cancelEdit();
        else this.original = text;
      }
      if (!regenerateMemories) return;
      if (saved.memoryRegenerateFailed) {
        this.toasts.error('Saved, but the memories could not be regenerated');
      } else if (saved.memoryJobId) {
        const retired = saved.memoriesRetired ?? 0;
        this.toasts.success(
          `Saved. ${retired} ${retired === 1 ? 'memory' : 'memories'} retired; fresh ones are being drawn from the new text.`,
        );
      }
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to update message'));
    }
  }

  async deleteMessage(messageId: string): Promise<void> {
    const groupId = this.data.messages().find((m) => m.id === messageId)?.swipeGroupId;
    const swipes = (groupId && this.data.swipeStates()[groupId]?.total) || 1;
    const confirmed = await this.dialogs.confirm({
      body:
        swipes > 1
          ? `Strike this message from the record, and every swipe in its group with it: all ${swipes} go together. It cannot be undone.`
          : 'Strike this message from the record? It cannot be undone.',
      confirmLabel: swipes > 1 ? `Delete all ${swipes} swipes` : 'Delete message',
      tone: 'danger',
    });
    if (!confirmed) return;

    const next = this.lineAfter(messageId);
    try {
      const { ok, result } = await askDeleteMessage(messageId, this.savedChoice('delete'));
      if (result.requiresConfirmation) {
        this.askAboutMemories(questionAbout('delete', messageId, result, this.deleteWithMemories));
        return;
      }
      if (!ok) throw new Error('Failed to delete message');
      this.removed(messageId, next);
      this.sayWhatWent(result);
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to delete message'));
    }
  }

  /** The choice saved for the memories of a line, or undefined when the person is to be asked. */
  savedChoice(act: LineAct): MemoryCascadeAction | undefined {
    const { action } = savedCascadeChoice(act, this.settings.data()?.memoryCascadePreferences);
    return action === 'ASK_EVERY_TIME' ? undefined : action;
  }

  /** Put a question to the person; nothing has been done yet. */
  askAboutMemories(question: MemoryCascadeQuestion): void {
    this.memoryQuestion.set(question);
  }

  /**
   * The answer to {@link memoryQuestion}; a remembered one is kept in the chat
   * settings. The server asks anew when more would go than the person was shown;
   * that question takes this one's place and waits for another click.
   */
  async answerMemoryQuestion(action: MemoryCascadeAction, remember: boolean): Promise<void> {
    const question = this.memoryQuestion();
    // A second click while the first is out would do it twice, or to a line that is gone.
    if (!question || this.answeringMemoryQuestion()) return;
    this.answering.update((open) => new Set(open).add(question));
    try {
      if (remember) {
        await this.settingsWriter.save({ memoryCascadePreferences: cascadeChoicePatch(question.act, action) });
        // Left while the choice was being saved: the line was to stay as it is after all.
        if (this.memoryQuestion() !== question) return;
      }
      const again = await question.carryOut(question, action);
      if (again) this.toasts.warning('More memories have gathered since you were asked, so the message still stands. Pray look over the new count.');
      // Another line may be asked about by now. One that was left is asked about again, as the delete was given.
      this.memoryQuestion.update((open) => (open === question || open === null ? again : open));
    } finally {
      this.answering.update((open) => new Set([...open].filter((one) => one !== question)));
    }
  }

  canResend(messageId: string): boolean {
    return canResendMessage(this.data.messages(), messageId);
  }

  /** Take an unanswered line back into the composer, to be sent again. */
  async resend(message: Message): Promise<void> {
    const rows = this.data.messages();
    const at = rows.findIndex((m) => m.id === message.id);
    if (at === -1) return;
    for (const row of rows.slice(at + 1)) {
      // A blank reply formed no memories; those of its turn are the line's, which keeps them below.
      if (row.role === 'ASSISTANT' && !row.content?.trim()) {
        await deleteMessageWithMemories(row.id, 'KEEP_MEMORIES').catch(() => undefined);
      }
    }
    try {
      const { ok, result } = await askDeleteMessage(message.id);
      // Memories hang on the line, so the server has deleted nothing yet: they stay, and the line goes.
      if (result.requiresConfirmation) await deleteMessageWithMemories(message.id, 'KEEP_MEMORIES');
      else if (!ok) throw new Error('Failed to delete original message');
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to resend message'));
      return;
    }
    this.data.setMessages((current) => {
      const index = current.findIndex((m) => m.id === message.id);
      return index === -1 ? current : current.slice(0, index);
    });
    this.host.returnToComposer({
      text: message.content.replace(/\n?\[Attached: [^\]]+\]$/, '').trim(),
      attachedFiles: (message.attachments ?? []).map(({ id, filename, filepath, mimeType }) => ({
        id,
        filename,
        filepath,
        mimeType,
        url: filepath.startsWith('/') ? filepath : `/${filepath}`,
      })),
      establishedFact: message.isEstablishedFact ?? false,
    });
    setTimeout(() => this.host.focusComposer(), 100);
    this.toasts.success('Message restored to input. Press Enter to resend.');
  }

  async copy(content: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(content);
      this.toasts.success('Message copied to clipboard!');
    } catch (err) {
      console.warn('[Salon] Clipboard write refused', err);
      this.toasts.error('The message could not be copied to the clipboard.');
    }
  }

  toggleSource(messageId: string): void {
    this.sourceViews.update((open) => {
      const next = new Set(open);
      if (!next.delete(messageId)) next.add(messageId);
      return next;
    });
  }

  /** Delete the line by the answer to `question`. Answers the question the server asks instead, if it does. */
  private readonly deleteWithMemories: MemoryCascadeQuestion['carryOut'] = async (question, action) => {
    const { messageId } = question;
    const next = this.lineAfter(messageId);
    try {
      const deleted = await deleteMessageWithMemories(messageId, action, question.memoryCountBeyondLine);
      // The saved choice is still the one the dialog opened on and marked.
      if (deleted.requiresConfirmation) return { ...questionAbout('delete', messageId, deleted, this.deleteWithMemories), savedAction: question.savedAction };
      this.removed(messageId, next);
      this.sayWhatWent(deleted);
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to delete message'));
    }
    return null;
  };

  /** The line is gone; say what became of the memories, and which half failed if one did. */
  private sayWhatWent(deleted: MessageDeletedResponse): void {
    const count = deleted.memoriesDeleted;
    const memories = `${count} ${count === 1 ? 'memory' : 'memories'}`;
    if (deleted.memoryDeleteFailed) {
      this.toasts.error('The message is struck from the record, but its memories would not go quietly: the Commonplace Book may still hold them.');
    } else if (deleted.memoryRegenerateFailed) {
      this.toasts.error(
        count > 0
          ? `The message is struck from the record, and ${memories} with it, but no fresh ones could be drawn from what is left of the turn.`
          : 'The message is struck from the record, but no fresh memories could be drawn from what is left of the turn, so the old ones may still stand.',
      );
    } else if (count > 0) {
      const drawing = deleted.memoryJobId ? '; fresh ones are being drawn from what is left of the turn' : '';
      this.toasts.success(`Deleted message and ${memories}${drawing}`);
    }
  }

  private lineAfter(messageId: string): string | null {
    const rows = this.data.messages();
    const at = rows.findIndex((m) => m.id === messageId);
    return at >= 0 ? (rows[at + 1]?.id ?? null) : null;
  }

  private removed(messageId: string, next: string | null): void {
    this.data.setMessages((rows) => withoutDeleted(rows, messageId));
    setTimeout(() => this.host.scrollAfterDelete(next), 100);
  }
}
