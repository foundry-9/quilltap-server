/**
 * What the Profile page reads: the operator's profile and the data directory.
 * Shared by the React page (`components/profile/`) and the Angular one
 * (`web/src/app/surfaces/profile/`).
 *
 * @module lib/ui/profile
 */

/** `GET /api/v1/user/profile`: the instance's one user. */
export interface UserProfile {
  id: string
  username: string
  email: string | null
  name: string | null
  image: string | null
  createdAt: string
  updatedAt: string
}

/** Data directory info from `GET /api/v1/system/data-dir`, as far as the page reads it. */
export interface DataDirInfo {
  path: string
  source: 'environment' | 'platform-default'
  sourceDescription: string
  platform: 'docker' | 'linux' | 'darwin' | 'win32'
  isDocker: boolean
  canOpen: boolean
}

/** Platform display names. */
export const platformNames: Record<string, string> = {
  docker: 'Docker',
  linux: 'Linux',
  darwin: 'macOS',
  win32: 'Windows',
}
