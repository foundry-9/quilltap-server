import { Injectable, effect, signal } from '@angular/core';

import { injectNarrowLayout } from '../../ui/narrow-layout';
import { booleanCodec, persistentState } from '../../ui/persistent-state';

/** The drawer's width in pixels, unless a person has dragged it to another. */
const DEFAULT_WIDTH = 288;

const WIDTH_CODEC = {
  parse: (raw: string) => {
    const width = parseInt(raw, 10);
    return Number.isFinite(width) ? width : undefined;
  },
  serialize: String,
};

/**
 * Whether the participants drawer is open, and how wide: shared by the drawer
 * and, in a narrow window, the toolbar's Participants button. The width and
 * the folded state are kept in the browser under React's keys.
 */
@Injectable()
export class RoomDrawer {
  /** The window is a phone's: the drawer has no strip, and opens over the whole pane from the toolbar. */
  readonly narrowWindow = injectNarrowLayout();
  /** Open over the chat, where there is no room beside it. Never kept. */
  readonly overlayOpen = signal(false);
  /** Folded to the strip of faces, where there is room beside the chat. */
  readonly folded = persistentState('quilltap.chat-sidebar.collapsed', true, booleanCodec);
  readonly width = persistentState('quilltap.chat-sidebar.width', DEFAULT_WIDTH, WIDTH_CODEC);

  constructor() {
    // A widened window starts from the strip again.
    effect(() => {
      if (!this.narrowWindow()) this.overlayOpen.set(false);
    });
  }
}
