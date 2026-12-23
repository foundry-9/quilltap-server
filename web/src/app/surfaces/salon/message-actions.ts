import { Injectable, inject, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { MessageEditImpact } from '@/lib/schemas/message-edit-impact.types';
import type { MemoryCascadeAction } from '@/lib/schemas/settings.types';
import { canResendMessage } from '@/lib/ui/salon/resend-target';
import type { AttachedFile, Message } from '@/lib/ui/salon/types';

import { injectChatSettings, injectChatSettingsMutation } from '../../data/chat-settings';
import { askDeleteMessage, deleteMessageWithMemories, readEditImpact, saveMessageEdit } from '../../data/salon-turn';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { SalonChatData } from './chat-data';

/** The open editor's check of what the edit disturbs. */
export interface EditImpactState {
  messageId: string;
  status: 'loading' | 'ready' | 'error';
  impact: MessageEditImpact | null;
}

/** A delete that has to ask what becomes of the memories. */
export interface MemoryCascadeQuestion {
  messageId: string;
  memoryCount: number;
  isSwipeGroup: boolean;
  swipeCount?: number;
}

/** What the actions ask of the page around the transcript. */
export interface MessageActionHost {
  /** Put a line back in the composer to be sent again, keeping any words already there below it. */
  returnToComposer: (text: string, attachments: AttachedFile[]) => void;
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
 * What a person does to a line already in the transcript: edit, delete,
 * resend, copy, view its source. The port of `useMessageActions`.
 *
 * It departs from React in four places where React loses or doubles what a
 * person has typed (`web/port/L3/divergences.md`): opening another line's editor
 * over unsaved words asks first; words typed while a save is in flight stay in
 * the editor; Resend keeps what was already in the composer, and deletes the old
 * line even when memories hang on it.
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
      this.data.setMessages((rows) => rows.map((m) => (m.id === messageId ? { ...m, content: text, renderedHtml: null } : m)));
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

    const preference = this.settings.data()?.memoryCascadePreferences?.onMessageDelete || 'ASK_EVERY_TIME';
    if (preference !== 'ASK_EVERY_TIME') {
      await this.deleteWithMemories(messageId, preference);
      return;
    }
    const next = this.lineAfter(messageId);
    try {
      const { ok, result } = await askDeleteMessage(messageId);
      if (result.requiresConfirmation) {
        this.memoryQuestion.set({
          messageId,
          memoryCount: result.memoryCount,
          isSwipeGroup: result.isSwipeGroup,
          swipeCount: Array.isArray(result.messageIds) ? result.messageIds.length : undefined,
        });
        return;
      }
      if (!ok) throw new Error('Failed to delete message');
      this.removed(messageId, next);
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to delete message'));
    }
  }

  /** The answer to {@link memoryQuestion}; a remembered one is kept in the chat settings. */
  async answerMemoryQuestion(action: MemoryCascadeAction, remember: boolean): Promise<void> {
    const question = this.memoryQuestion();
    if (!question) return;
    if (remember) {
      await this.settingsWriter.save({
        memoryCascadePreferences: {
          onMessageDelete: action,
          onSwipeRegenerate: this.settings.data()?.memoryCascadePreferences?.onSwipeRegenerate || 'DELETE_MEMORIES',
        },
      });
    }
    await this.deleteWithMemories(question.messageId, action);
    this.memoryQuestion.set(null);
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
      if (row.role === 'ASSISTANT' && !row.content?.trim()) await askDeleteMessage(row.id).catch(() => undefined);
    }
    try {
      const { ok, result } = await askDeleteMessage(message.id);
      // Memories hang on the line, so the server has deleted nothing yet: they
      // stay, and the line goes (React takes this answer for a delete, and the line is then in the chat twice).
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
    this.host.returnToComposer(
      message.content.replace(/\n?\[Attached: [^\]]+\]$/, '').trim(),
      (message.attachments ?? []).map(({ id, filename, filepath, mimeType }) => ({
        id,
        filename,
        filepath,
        mimeType,
        url: filepath.startsWith('/') ? filepath : `/${filepath}`,
      })),
    );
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

  private async deleteWithMemories(messageId: string, action: MemoryCascadeAction): Promise<void> {
    const next = this.lineAfter(messageId);
    try {
      const { memoriesDeleted } = await deleteMessageWithMemories(messageId, action);
      this.removed(messageId, next);
      if (memoriesDeleted > 0) {
        this.toasts.success(`Deleted message and ${memoriesDeleted} ${memoriesDeleted === 1 ? 'memory' : 'memories'}`);
      }
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to delete message'));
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
