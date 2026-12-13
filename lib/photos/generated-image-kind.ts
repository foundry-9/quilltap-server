/**
 * What kind of generated picture a stored file is, judged by where it was
 * stored. One definition, shared by the chat gallery and the dynamic
 * backgrounds' pools (`lib/dynamic-backgrounds/pools.ts`).
 *
 * `folderPath` is the folder the file was filed under (`/a/b/`; for a
 * re-filed link, the folder it was filed under before, `filedFolderPaths`).
 * `paths` are the relative paths of the mount-index links over the file's
 * bytes (empty when none is to be judged by its path).
 *
 * @module photos/generated-image-kind
 */

/** Where a stored file was filed, as these judgements read it. */
export interface FiledFolder {
  folderPath?: string | null;
}

/**
 * A Lantern backdrop, recognised by where it was stored: `generated/` in its
 * own mount, or the `/story-backgrounds/` folder the job files every backdrop
 * under. A superseded backdrop is no longer `storyBackgroundImageId`, so one
 * that never reached a mount is known only by its folder.
 */
export function isStoryBackgroundFile(
  file: FiledFolder,
  paths: readonly string[],
): boolean {
  if (file.folderPath === '/story-backgrounds/') return true;
  return paths.some((p) => p.toLowerCase().startsWith('generated/'));
}

/**
 * An Aurora repaint, recognised by where it was stored: `images/history/` in
 * the character's vault, or the legacy `/character-avatars/` project folder
 * for a chat whose files live in a project mount.
 */
export function isAvatarFile(
  file: FiledFolder,
  paths: readonly string[],
): boolean {
  if (file.folderPath === '/character-avatars/') return true;
  return paths.some((p) => p.toLowerCase().startsWith('images/history/'));
}
