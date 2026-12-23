import { Injectable, signal } from '@angular/core';

/**
 * The replies pasted for turns the Courier carries, by message, until each is
 * sent. The transcript draws only the rows near the view, and none while the
 * chat is behind another tab, so a field that kept its own text would lose a
 * long reply to a scroll or a look elsewhere, as React's does.
 */
@Injectable({ providedIn: 'root' })
export class CourierReplies {
  private readonly replies = signal<ReadonlyMap<string, string>>(new Map());

  of(messageId: string): string {
    return this.replies().get(messageId) ?? '';
  }

  keep(messageId: string, text: string): void {
    this.replies.update((replies) => {
      const next = new Map(replies);
      if (text) next.set(messageId, text);
      else next.delete(messageId);
      return next;
    });
  }
}
