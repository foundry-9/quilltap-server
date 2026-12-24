# Native share: the shell's contract

Status: **complete** 2026-12-13. Built 2026-11-30 (quilltap-server 4.15-dev; quilltap-shell 4.2.8, `1e3abfa`); both sides type-check and the server side is unit-tested. The §8 hand checklist was walked on macOS and passed 2026-12-13. This page is for whoever builds the share capability in [quilltap-shell](https://github.com/foundry-9/quilltap-shell). It says what the shell must supply, what the page sends, and how the two behave together. Read it on its own; it does not depend on the server's code. File references to the shell are to quilltap-shell 4.2.7 (`486e2e8`).

---

## 0. What exists today, and what changes

The page can download a file (`saveFile`, `downloadUrl`) and copy an image (`copyImageToClipboard`) through the `window.quilltap` bridge. It cannot hand a file to the operating system's share sheet. Electron does not implement the browser's `navigator.share`, so the shell has to provide it.

The change, in short:

1. Expose a new bridge method, `share` (§2), **on macOS only**.
2. Turn the payload into files on disk and show the system share menu (§3, §4).
3. Add **Share…** to the right-click menu on any image (§5), macOS only.
4. Add `NATIVE_SHARE` to `SHELL_CAPABILITIES`, macOS only (§6).

Nothing else in the shell changes. The server gains no API route: the page passes the same URLs it already uses for Download.

**Why macOS only.** Electron ships `ShareMenu` for macOS and nothing for Windows or Linux. Windows needs a native add-on (`DataTransferManager`); Linux has no system share sheet. The page finds out by looking for the bridge method (§2.1), so adding Windows later is a shell-only change.

## 1. What the user sees

- In the app, a **Share…** button or menu entry on documents and in the image viewers. Pressing it opens the macOS share menu (AirDrop, Mail, Messages, Notes and so on) at the button.
- Right-clicking any image shows **Share…** in the shell's own context menu.
- On Windows and Linux, and in a shell older than this one, neither appears. Download and Copy work as before.

## 2. The bridge method

The server declares this on `window.quilltap` (`types/quilltap-bridge.d.ts`):

```ts
interface QuilltapShareFile {
  /** The name to share the file under, with its extension. */
  filename: string
  /** A URL on the app's own origin, relative (`/api/v1/…`) or absolute. The shell downloads it. */
  url?: string
  /** Bytes made in the page (a rendered diagram, the text in an editor). */
  data?: ArrayBuffer
}

interface QuilltapSharePayload {
  /** A subject line for targets that take one. Advisory; the shell may ignore it. */
  title?: string
  /** Plain text to share. */
  text?: string
  /** An external http(s) link to share as a link. */
  url?: string
  /** Each entry has exactly one of `url` or `data`. */
  files?: QuilltapShareFile[]
  /** Where to show the menu: CSS pixels from the top-left of the page's viewport. */
  anchor?: { x: number; y: number }
}

interface QuilltapShareResult {
  ok: boolean
  /** A short reason when `ok` is false. Logged by the page, not shown word for word. */
  error?: string
}

share?: (payload: QuilltapSharePayload) => Promise<QuilltapShareResult>
```

`ok: true` means the share menu was shown. macOS does not report whether the user went on to share, so the shell cannot either.

The page always sends a `filename`. Inside the shell the field is optional, because the shell's own right-click path (§5) has none to give.

The page only logs `error`; it never shows it. The strings the shell returns are `not-main-window`, `nothing-to-share`, `foreign-url`, `HTTP <status>`, `empty-response`, `too-many-files`, `invalid-text`, `invalid-url`, `invalid-files`, `invalid-file`, `invalid-anchor`, `window-closed`, `unsupported-platform` and `share-failed`.

### 2.1 Presence is the signal

The page shows Share only when `typeof window.quilltap?.share === 'function'`. It never reads the capability flag for this: a remote-mode server is not spawned by the shell and never receives the flag, yet sharing works there too.

So the preload must expose `share` **only where it works**:

```ts
// preload.ts
contextBridge.exposeInMainWorld('quilltap', {
  // ...existing bridge methods...
  ...(process.platform === 'darwin'
    ? { share: (payload: unknown) => ipcRenderer.invoke('app:share', payload) }
    : {}),
})
```

## 3. From payload to files

Handle `app:share` in the main process. Treat the payload as untrusted input from a web page.

**Who may ask.** Honour the request only when `event.sender` is the main window's `webContents`. Anything else returns `{ ok: false, error: 'not-main-window' }`.

**What may be shared.** At least one of `text`, `url` or `files` must be present; otherwise `{ ok: false, error: 'nothing-to-share' }`. At most 10 files.

**A `url` file.**

- Resolve it against `serverBaseUrl()` with `new URL(url, base)`. Accept it only when the result has the **same origin** as `serverBaseUrl()`. Refuse anything else (`error: 'foreign-url'`). The page never needs the shell to fetch another site.
- Fetch it with the main window's session: `mainWindow.webContents.session.fetch(resolved)`. That uses the page's network stack, cookies and `Host`, so the server's origin gate treats it as the page's own request. Do not use Node's `fetch` with `serverFetchBaseUrl()` here.
- A non-2xx answer is a failure: `{ ok: false, error: 'HTTP 404' }`.
- Stream the body to disk (`stream.pipeline` from `Readable.fromWeb(response.body)`); do not buffer it. A story background can be tens of megabytes.

**A `data` file.** Write the buffer to disk, as `app:save-file` does today. A typed-array view is accepted as well as an `ArrayBuffer`.

**The top-level `url`.** Must parse as `http:` or `https:`. It goes into `SharingItem.urls` as it is; the shell does not fetch it.

**Filenames.**

- Use the payload's `filename` when there is one. The context menu (§5) sends none: then read it from the response's `Content-Disposition` (prefer `filename*`, percent-decoded, over `filename`), and fall back to the last segment of the URL's path.
- Make it safe before use: take `path.basename`, replace path separators, colons and control characters with `_`, trim it, cap it at 200 characters, and fall back to `Shared file` if nothing is left.
- If the name has no extension and the response's `Content-Type` is one of `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`, `application/pdf` or `text/plain`, add the matching one. The receiving app chooses how to open the file by its extension.

**Where the files go.**

```
<app.getPath('temp')>/quilltap-share/<random uuid>/<filename>
```

One folder per share, so files from two shares never collide. Two files with the same name in one share are kept apart as `name.ext` and `name (2).ext`.

**Cleaning up.** The app that receives the file may still be reading it after the menu closes, so never delete on close. Instead:

- remove the whole `quilltap-share` folder when the app starts and on `will-quit`;
- before each share, remove share folders more than an hour old.

A failed share removes its own folder.

## 4. Showing the menu

```ts
const menu = new ShareMenu({ filePaths, texts, urls })   // omit the empty arrays
menu.popup({ window: mainWindow, x, y })
```

- With an `anchor`, pass `x` and `y` as `Math.round(anchor.x * zoom)` and `Math.round(anchor.y * zoom)`, where `zoom` is `mainWindow.webContents.getZoomFactor()`. The page measures in CSS pixels; the menu is placed in window points.
- Without one, pass neither, and the menu opens at the mouse cursor.
- `title` has no place in `SharingItem`. Ignore it.
- Return `{ ok: true }` once `popup` has been called. Catch everything else and return `{ ok: false, error }` with a short message; log the detail to the console as the other handlers do.

## 5. Right-click on an image

`createMainWindow` already builds a context menu in its `context-menu` handler (spelling, edit actions, Inspect Element in dev). On macOS, when `params.mediaType === 'image'` and `params.srcURL` is usable, add **Share…** after the edit actions, with a separator before it.

The click prepares the file first and then opens the share menu at the point that was right-clicked (`params.x`, `params.y`, already in the units `popup` wants). Do not use the `shareMenu` menu role: it needs the file on disk before the context menu opens, which would delay every right-click on an image.

| `params.srcURL` | What is shared |
|---|---|
| Same origin as `serverBaseUrl()` | The file, downloaded as in §3 with no `filename` given |
| `data:` | A PNG made with `nativeImage.createFromDataURL(...).toPNG()`, named `image.png`. If the result is empty (an SVG data URL, say), do nothing and log it |
| Other `http:` or `https:` | The link, in `urls` |
| Anything else (`blob:` and so on) | No **Share…** entry |

This entry is what makes "any image" true: thumbnails, avatars and pictures in the middle of a message have no button of their own. The page sets no `contextmenu` handlers, so nothing competes with it.

## 6. The capability flag

Add `NATIVE_SHARE` to `SHELL_CAPABILITIES` in `electron/constants.ts`, on macOS only:

```ts
const CAPABILITY_FLAGS = [
  'SPELLCHECK_DICTIONARY',
  'NATIVE_NAV_MENU',
  ...(process.platform === 'darwin' ? ['NATIVE_SHARE'] : []),
]

export const SHELL_CAPABILITIES = CAPABILITY_FLAGS.join(',')
```

The embedded manager and the Docker manager already pass that constant to the server as `QUILLTAP_SHELL_CAPABILITIES`. The server shows it in `GET /api/v1/system/data-dir` and in the Almanack. Nothing on the server branches on it (§2.1); it is there for the record and for support.

The shell's `CLAUDE.md` and `README.md` still give `OPENS_FS_PATH,DOWNLOADS_FILE` as example flags. Those were never real. Replace them with the three that exist.

## 7. Old and new together

| Shell | Server | What happens |
|---|---|---|
| Before this change | With Share | No bridge method, and Electron has no `navigator.share`, so the page shows no Share control |
| With this change, macOS | Before Share | No buttons in the page. Right-click **Share…** on images works, because it needs only the bytes |
| With this change, macOS | With Share | Buttons and right-click |
| With this change, Windows or Linux | With Share | No bridge method, so no Share control. Download and Copy as before |

Docker and remote modes need nothing extra. The shell downloads from the same origin the window shows, wherever that server runs, and shares the copy it made on the host.

## 8. Checklist for the shell's implementation

- [x] `preload.ts` exposes `share` on macOS only; the method calls `ipcRenderer.invoke('app:share', payload)`.
- [x] `app:share` answers only the main window, refuses an empty payload, more than 10 files and any file URL off the app's origin.
- [x] File URLs are fetched with the main window's `session.fetch` and streamed to disk.
- [x] Filenames are made safe; a missing one comes from `Content-Disposition`, then the URL.
- [x] Files land in `<temp>/quilltap-share/<uuid>/`; the folder is swept at start, at quit, and for entries over an hour old.
- [x] The menu opens at `anchor` (scaled by the zoom factor) or at the cursor.
- [x] The image context menu gains **Share…** on macOS, by the table in §5.
- [x] `NATIVE_SHARE` is in `SHELL_CAPABILITIES` on macOS only.
- [x] `CLAUDE.md`, `README.md` and `CHANGELOG.md` are updated; `npm run typecheck` passes.

Checked by hand on macOS (all passed 2026-12-13), with `npm run electron:dev` against a server that has Share:

- [x] 1. Open a picture full-screen and press Share. The share menu opens at the button. Send it to Notes or AirDrop; the file arrives under its real name with the right extension.
- [x] 2. In the Scriptorium, choose **Share…** from a Markdown file's ⋮ menu, then from a PDF in a database-backed store. Both arrive intact.
- [x] 3. Open a diagram's lightbox and press Share PNG. A PNG arrives.
- [x] 4. Tab to a Share button and press Enter with the mouse elsewhere. The menu still opens at the button.
- [x] 5. Set the zoom to 125% (View → Zoom In) and repeat step 1. The menu is still at the button.
- [x] 6. Right-click an avatar, a thumbnail and a picture inside a message. Each offers **Share…** and shares the picture.
- [x] 7. Right-click selected text. The menu is as before, with no Share entry.
- [x] 8. Quit the app. `<temp>/quilltap-share` is gone.

## 9. Where the server side lives

For reference only; the shell needs none of these files.

| What | Where |
|---|---|
| Bridge declaration | `types/quilltap-bridge.d.ts` |
| The one door for sharing (shell, then the browser's Web Share API, then nothing) | `lib/share-utils.ts` |
| The service the buttons use | `ShareService` in `web/src/app/ui/share.ts` |
| The rule that nothing else calls `navigator.share` or `quilltap.share` | `__tests__/unit/lib/share-chokepoint.test.ts`, [frontend.md](../../rules/frontend.md) |
| The bytes a share downloads | `lib/api/serve-stored-bytes.ts` (the same routes Download uses) |
