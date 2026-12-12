/**
 * Homepage Types
 *
 * Props for the homepage components. The data shapes (`RecentChat`,
 * `HomepageProject`, `HomepageCharacter`) are in
 * lib/services/home-data.types.ts, beside the service that builds them.
 */

import type { HomepageCharacter, HomepageProject, RecentChat } from '@/lib/services/home-data.types'

/** Props for WelcomeSection */
export interface WelcomeSectionProps {
  displayName: string
  /** No chats yet: greet a newcomer rather than welcome them "back" */
  firstVisit?: boolean
}

/** Props for ChatsBand: the resume card and the recent list beside it */
export interface ChatsBandProps {
  chats: RecentChat[]
}

/** Props for RecentChatsSection */
export interface RecentChatsSectionProps {
  /** Already filtered by quick-hide, newest first */
  chats: RecentChat[]
}

/** Props for ProjectsSection */
export interface ProjectsSectionProps {
  projects: HomepageProject[]
}

/** Props for CharactersSection */
export interface CharactersSectionProps {
  characters: HomepageCharacter[]
  /** How many characters there are in all, shown ones included */
  total: number
}
