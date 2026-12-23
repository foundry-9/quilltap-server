# L9 — Terminals: what the census still lists, and why

Each line is one the census prints for L9 (`npx tsx scripts/port-census.ts L9`), with its reason (spec 2 §5.9).

- `string: Closed` — the React line is dead code: the badge in `components/terminal/Terminal.tsx` is drawn only when `onClose` is passed, and no caller passes it (`TerminalPane.tsx`, `TerminalEmbed.tsx`, `TerminalDialogLauncher.tsx`).

Not census lines:

- **The end of a session is always said.** React writes "[session ended — …]" from the state `exited`, which the server's closing of the socket turns into `error` at once; when both land in one render, or the exit comes before xterm has loaded, the line is missed and the terminal still takes typing. Angular writes it from the exit record, so the race is gone (`terminal.spec.ts`, "says that the session ended, once, and takes no more typing").
- **A folded embed is remembered through `persistentState`,** under React's key (`terminalEmbed:<session>:collapsed`). It writes the key when the embed is first drawn, where React writes it on the first press, and follows a change made in another browser tab.
- **The serialize addon is not loaded.** React loads `@xterm/addon-serialize` and never calls it.

Left for other lanes (spec 3 §4.4):

- **The Salon (L3)** opens and holds a terminal: the composer's button, the shortcut, the pane drawn into the terminal tab, the picker, and the readers of `quilltap:terminal-exited` and `quilltap:chat-update`. Until it lands, the flows in `web/e2e/l9/terminal.spec.ts` and `terminal.a11y.ts` are declared `notPortedYet` on L3 and the terminal tab is empty.
- **The Call Board's dialog** (`CallBoardDialog.tsx`, L5) is a wrapper of six settings on the modal; `terminal-dialog-launcher.ts` sets them on `qt-modal` itself.
- **The document tab (L8)** is the same portal host as the terminal's: `qt-tab-portal-host` with `kind="document"`.
