/**
 * Type declarations for the Quilltap desktop bridge.
 *
 * When running inside the Quilltap Electron shell (separate repository),
 * `window.quilltap` is exposed via contextBridge. In a regular browser
 * this object does not exist — all consumers use optional chaining.
 */

interface QuilltapElectronBridge {
  // --- Splash lifecycle (only meaningful in the splash window) ---
  onUpdate: (callback: (data: unknown) => void) => void;
  onError: (callback: (data: unknown) => void) => void;
  retry: () => void;
  quit: () => void;

  // --- Directory chooser ---
  getDirectories: () => Promise<unknown>;
  selectDirectory: () => Promise<string>;
  removeDirectory: (dirPath: string) => void;
  startWithDirectory: (dirPath: string) => void;
  setAutoStart: (enabled: boolean) => void;
  showDirectoryChooser: () => void;
  onDirectories: (callback: (data: unknown) => void) => void;

  // --- File downloads (used by main app window) ---
  saveFile: (data: ArrayBuffer, filename: string) => Promise<boolean>;
  downloadUrl: (url: string) => Promise<void>;

  // --- Clipboard ---
  copyImageToClipboard: (dataUrl: string) => Promise<boolean>;

  // --- File system ---
  openPath: (dirPath: string) => Promise<void>;

  // --- Share (optional — present only where the shell can show a share menu) ---
  /**
   * Hand files, text or a link to the operating system's share menu. The
   * shell exposes this only on platforms where it works (macOS today), so its
   * presence is the signal; the `NATIVE_SHARE` capability flag is not. Call it
   * only through `lib/share-utils.ts`.
   */
  share?: (payload: QuilltapSharePayload) => Promise<QuilltapShareResult>;

  // --- Native menu bar (optional — present only when the shell builds one) ---
  /**
   * Register the page's handler for a native navigation menu click. The shell
   * sends the clicked item's id (`GET /api/v1/system/navigation`); the page
   * runs the same activator a rail click runs. Returns an unsubscribe when the
   * shell supplies one.
   */
  onNavigate?: (handler: (itemId: string) => void) => (() => void) | void;

  // --- Spellcheck (optional — present only when the shell ships the bridge) ---
  setDictionaryWords?: (words: string[]) => Promise<void>;
  setSpellCheckerLanguages?: (codes: string[]) => Promise<void>;
  getSpellCheckerStatus?: () => Promise<{
    enabled: boolean;
    languages: string[];
    availableLanguages: string[];
  }>;
}

declare global {
  /**
   * One file in a share request. Exactly one of `url` or `data` is set.
   * Contract: docs/developer/features/complete/native-share-shell-contract.md.
   */
  interface QuilltapShareFile {
    /** The name to share the file under, with its extension. */
    filename: string;
    /** A URL on the app's own origin (relative or absolute). The shell downloads it. */
    url?: string;
    /** Bytes made in the page (a rendered diagram, the text in an editor). */
    data?: ArrayBuffer;
  }

  /** What the page asks the shell to hand to the operating system's share menu. */
  interface QuilltapSharePayload {
    /** A subject line for targets that take one. Advisory. */
    title?: string;
    /** Plain text to share. */
    text?: string;
    /** An external http(s) link to share as a link. */
    url?: string;
    files?: QuilltapShareFile[];
    /** Where to show the menu: CSS pixels from the top-left of the viewport. */
    anchor?: { x: number; y: number };
  }

  interface QuilltapShareResult {
    /** True once the share menu has been shown — not that anything was sent. */
    ok: boolean;
    /** A short reason when `ok` is false. */
    error?: string;
  }

  interface Window {
    quilltap?: QuilltapElectronBridge;
  }
}

export {};
