/**
 * The document stores' index, in a database of its own.
 *
 * @module lib/database/tables/mount-index
 */

import {
  DocMountChunkSchema,
  DocMountDocumentSchema,
  DocMountFileLinkSchema,
  DocMountFileSchema,
  DocMountFolderSchema,
  DocMountPointSchema,
  GroupCharacterMemberSchema,
  GroupDocMountLinkSchema,
  ProjectDocMountLinkSchema,
} from '@/lib/schemas/mount-index.types';
import { defineRawTable, defineTable } from './define-table';

export const docMountPoints = defineTable({
  name: 'doc_mount_points',
  database: 'mountIndex',
  schema: DocMountPointSchema,
});

export const docMountFolders = defineTable({
  name: 'doc_mount_folders',
  database: 'mountIndex',
  schema: DocMountFolderSchema,
});

export const docMountFiles = defineTable({
  name: 'doc_mount_files',
  database: 'mountIndex',
  schema: DocMountFileSchema,
});

export const docMountFileLinks = defineTable({
  name: 'doc_mount_file_links',
  database: 'mountIndex',
  schema: DocMountFileLinkSchema,
  heavy: ['extractedText'],
});

export const docMountDocuments = defineTable({
  name: 'doc_mount_documents',
  database: 'mountIndex',
  schema: DocMountDocumentSchema,
});

export const docMountBlobs = defineRawTable({
  name: 'doc_mount_blobs',
  database: 'mountIndex',
  columns: ['id', 'fileId', 'sha256', 'sizeBytes', 'storedMimeType', 'data', 'createdAt', 'updatedAt'],
});

export const docMountChunks = defineTable({
  name: 'doc_mount_chunks',
  database: 'mountIndex',
  schema: DocMountChunkSchema,
  blob: ['embedding'],
  heavy: ['content', 'embedding'],
});

export const docMountLinkAliases = defineRawTable({
  name: 'doc_mount_link_aliases',
  database: 'mountIndex',
  columns: ['legacyFileId', 'linkId', 'matchedBy', 'createdAt'],
});

export const docMountLinkMeta = defineRawTable({
  name: 'doc_mount_link_meta',
  database: 'mountIndex',
  columns: [
    'linkId', 'category', 'source', 'width', 'height', 'generationPrompt', 'generationModel',
    'generationRevisedPrompt', 'generationKey', 'generationModeration', 'tags', 'refiledFromFolder',
    'createdAt', 'updatedAt',
  ],
});

export const docMountLinkSubjects = defineRawTable({
  name: 'doc_mount_link_subjects',
  database: 'mountIndex',
  columns: ['linkId', 'subjectId', 'createdAt'],
});

export const groupCharacterMembers = defineTable({
  name: 'group_character_members',
  database: 'mountIndex',
  schema: GroupCharacterMemberSchema,
});

export const groupDocMountLinks = defineTable({
  name: 'group_doc_mount_links',
  database: 'mountIndex',
  schema: GroupDocMountLinkSchema,
});

export const projectDocMountLinks = defineTable({
  name: 'project_doc_mount_links',
  database: 'mountIndex',
  schema: ProjectDocMountLinkSchema,
});

export const MOUNT_INDEX_TABLES = [
  docMountPoints,
  docMountFolders,
  docMountFiles,
  docMountFileLinks,
  docMountDocuments,
  docMountBlobs,
  docMountChunks,
  docMountLinkAliases,
  docMountLinkMeta,
  docMountLinkSubjects,
  groupCharacterMembers,
  groupDocMountLinks,
  projectDocMountLinks,
] as const;
