/**
 * Every shared response type (API contract §5.9), and the names an operation's
 * `response` may give (`define.ts`).
 *
 * One file per resource: `profiles.ts` (spec 5's profile kernel),
 * `api-keys.ts`, `characters.ts`, `chats.ts`, `memories.ts`, `mount-points.ts`, `system.ts`. A new shared type is exported from its
 * resource's file and listed in `ResponseTypes` under its own name, so the
 * registry can name it; `__tests__/unit/lib/api/contract/responses.test.ts`
 * holds each registry name to an export of that name here and to no other
 * declaration outside this folder.
 *
 * Data layer: types only.
 */

import type * as ApiKeys from './api-keys';
import type * as Characters from './characters';
import type * as Chats from './chats';
import type * as Memories from './memories';
import type * as MountPoints from './mount-points';
import type * as System from './system';
import type * as Profiles from './profiles';

export type * from './api-keys';
export type * from './characters';
export type * from './chats';
export type * from './memories';
export type * from './mount-points';
export type * from './system';
export type * from './profiles';

/** Every type an operation may name as its `response`, keyed by its own name. */
export interface ResponseTypes {
  // Profiles (spec 5's profile kernel)
  ConnectionProfileListResponse: Profiles.ConnectionProfileListResponse;
  ConnectionProfileResponse: Profiles.ConnectionProfileResponse;
  ConnectionProfileCreatedResponse: Profiles.ConnectionProfileCreatedResponse;
  ConnectionProfileDeletedResponse: Profiles.ConnectionProfileDeletedResponse;
  ImageProfileListResponse: Profiles.ImageProfileListResponse;
  ImageProfileResponse: Profiles.ImageProfileResponse;
  ImageProfileCreatedResponse: Profiles.ImageProfileCreatedResponse;
  EmbeddingProfileListResponse: Profiles.EmbeddingProfileListResponse;
  EmbeddingProfileResponse: Profiles.EmbeddingProfileResponse;
  EmbeddingProfileCreatedResponse: Profiles.EmbeddingProfileCreatedResponse;
  EmbeddingProfileUpdatedResponse: Profiles.EmbeddingProfileUpdatedResponse;
  ProfileDeletedMessageResponse: Profiles.ProfileDeletedMessageResponse;
  // API keys
  ApiKeyListResponse: ApiKeys.ApiKeyListResponse;
  // Characters
  CharacterListResponse: Characters.CharacterListResponse;
  CharacterCreatedResponse: Characters.CharacterCreatedResponse;
  CharacterResponse: Characters.CharacterResponse;
  CharacterUpdatedResponse: Characters.CharacterUpdatedResponse;
  CharacterAvatarResponse: Characters.CharacterAvatarResponse;
  CharacterArchivedResponse: Characters.CharacterArchivedResponse;
  CharacterRehydratedResponse: Characters.CharacterRehydratedResponse;
  CharacterPhotoSavedResponse: Characters.CharacterPhotoSavedResponse;
  CharacterPhotoRemovedResponse: Characters.CharacterPhotoRemovedResponse;
  CharacterPromptResponse: Characters.CharacterPromptResponse;
  CharacterScenarioResponse: Characters.CharacterScenarioResponse;
  // Chats
  ChatListResponse: Chats.ChatListResponse;
  // Memories
  MemoryListResponse: Memories.MemoryListResponse;
  MemorySearchResponse: Memories.MemorySearchResponse;
  MemoryUpdatedResponse: Memories.MemoryUpdatedResponse;
  // The Scriptorium (mount points)
  MountFolderCreatedResponse: MountPoints.MountFolderCreatedResponse;
  MountFileWrittenResponse: MountPoints.MountFileWrittenResponse;
  // System
  SystemStatusResponse: System.SystemStatusResponse;
  UnlockStateResponse: System.UnlockStateResponse;
  BackgroundJobResponse: System.BackgroundJobResponse;
  AutonomousRoomListResponse: System.AutonomousRoomListResponse;
}

/** A name an operation's `response` may give. */
export type ResponseName = keyof ResponseTypes;
