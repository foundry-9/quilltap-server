import { inject, type ElementRef } from '@angular/core';

import type { Chat, Participant } from '@/lib/ui/salon/types';

import { DialogService } from '../../ui/dialog.service';
import { DISCARD_BODY } from '../../ui/modal';

/** Somebody in the chat a note or an announcement may be for. */
export interface AudienceCandidate {
  /** The seat, never the character: it is what is kept as the target. */
  participantId: string;
  name: string;
  controlledBy: 'llm' | 'user';
  avatarUrl: string | null;
  status?: string;
}

const seated = (chat: Chat | null): Participant[] =>
  (chat?.participants ?? []).filter((p) => p.type === 'CHARACTER' && !p.removedAt && p.character);

export function audienceCandidates(chat: Chat | null): AudienceCandidate[] {
  return seated(chat)
    .filter((p) => p.status !== 'removed')
    .map((p) => ({
      participantId: p.id,
      name: p.character!.name,
      controlledBy: p.controlledBy ?? 'llm',
      avatarUrl: p.character!.avatarUrl ?? null,
      status: p.status,
    }));
}

/** The characters in the chat, whatever their standing. */
export function presentCharacterIds(chat: Chat | null): Set<string> {
  return new Set(seated(chat).map((p) => p.character!.id));
}

/**
 * Asks before typed words are thrown away, as `qt-modal` does for a dirty
 * dialog. The floating dialogs these pieces use have no such guard, and any
 * Escape in the window closes them. True when there is nothing to lose.
 */
export function injectDiscardQuestion(): (dirty: boolean, inside: ElementRef<HTMLElement> | undefined) => Promise<boolean> {
  const dialogs = inject(DialogService);
  let asking = false;
  return async (dirty, inside) => {
    if (!dirty) return true;
    if (asking) return false;
    asking = true;
    try {
      return await dialogs.confirm({
        body: DISCARD_BODY,
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        tone: 'danger',
        origin: inside?.nativeElement,
      });
    } finally {
      asking = false;
    }
  };
}
