/**
 * The doors the shell opens that belong to other lanes (5.0 port, A6).
 *
 * The rail, the page toolbar and the address can each ask for something the
 * shell does not own: the New Chat dialog, the help chat, the Brahma console's
 * eligibility, the document picker, the quick-hide and theme panels. In React
 * those are providers mounted above the workspace; here each is an abstract
 * class a lane provides (in `app.config.ts`, or at the workspace route) when
 * it ports the surface. Until then the door is absent: the shell injects it
 * as optional, and where a person asked for it, says it is not ported.
 *
 * A lane implements the class and adds one provider line; nothing in the
 * shell changes.
 */

import { Injectable, inject, type Signal, type Type } from '@angular/core';

import type { NewChatIntentPayload } from '@/lib/navigation/workspace-address';

import { ToastService } from '../ui/toast.service';

/** What the New Chat dialog may be opened with (React's `NewChatModalOptions`, the fields the shell passes). */
export type NewChatOptions = Partial<NewChatIntentPayload> & {
  /** The name of the character `characterId` seeds, for the title and the opening question. */
  characterName?: string;
};

/** The New Chat dialog (`components/providers/new-chat-provider.tsx`). Lane L2 provides it. */
export abstract class NewChatDoor {
  abstract open(options?: NewChatOptions): void;
}

/** The help chat (`components/providers/help-chat-provider.tsx`). Lane L24 provides it. */
export abstract class HelpChatDoor {
  /** A help-enabled character with a tool-capable connection exists. */
  abstract readonly isEligible: Signal<boolean>;
  abstract readonly eligibilityLoading: Signal<boolean>;
  abstract openHelpChat(): void;
  /**
   * Which page the workspace is showing (the focused tab, as the href it
   * stands for), or null. The shell reports it; the pathname is always
   * `/workspace`, so the help chat cannot tell on its own (#247).
   */
  abstract reportWorkspacePageUrl(href: string | null): void;
}

/** Whether the Brahma console may be opened (`components/providers/brahma-console-provider.tsx`). */
export abstract class BrahmaConsoleDoor {
  /** A connection profile that allows tools exists. */
  abstract readonly isEligible: Signal<boolean>;
}

/** What the document picker hands back (React's `DocumentPickerModal` `onSelectDocument`). */
export interface PickedDocument {
  filePath?: string;
  title?: string;
  scope?: 'project' | 'document_store' | 'general';
  mountPoint?: string;
  targetFolder?: string;
}

/**
 * The document picker (`components/chat/DocumentPickerModal.tsx`), as the
 * rail's "Open Document" asks for it: chat-less, so it looks everywhere and
 * no conversation is told of edits. The lane that ports the picker provides it.
 */
export abstract class DocumentPickerDoor {
  /** Show the picker; `onSelect` is called with the choice, and not at all if it is dismissed. */
  abstract open(onSelect: (picked: PickedDocument) => void): void;
}

/** Quick-hide's state, for the rail's icon (`components/providers/quick-hide-provider.tsx`). */
export abstract class QuickHideDoor {
  /** Whether anything is hidden now. */
  abstract readonly hasAnyHidden: Signal<boolean>;
}

/** A panel the rail opens in a flyout rather than a page. */
export type NavPanelId = 'themes' | 'quick-hide';

/**
 * The contents of the rail's panels. A lane adds its loader; a panel with no
 * loader shows the not-ported line. Each component may inject
 * {@link NavRailService} to close the flyout.
 */
export abstract class NavPanelViews {
  abstract readonly views: Partial<Record<NavPanelId, () => Promise<Type<unknown>>>>;
}

/** Says, as a toast, that something a person asked for is not in the Angular app yet. */
@Injectable({ providedIn: 'root' })
export class NotPortedNotice {
  private readonly toasts = inject(ToastService);

  /** `what` reads as the subject: "The New Chat dialog". */
  say(what: string): void {
    this.toasts.info(notPortedSentence(what));
  }
}

/** The sentence shown where a surface is not ported. */
export function notPortedSentence(what: string): string {
  return `${what} has not been ported to the Angular app yet.`;
}
