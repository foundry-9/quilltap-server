/**
 * `writeLibraryFileBytes` files a project-less file under
 * `<subfolder>/<folder>/` in Quilltap Uploads when asked
 * (`keepFolderInUploads`, the `.qtap` import, refactor 4.17 Phase 8 part 2),
 * so the folder it was filed under lives on its link's path; otherwise under
 * `<subfolder>/` alone, as before. A project's file goes to its store's
 * folder either way. Both bridges are the global mocks from jest.setup.ts.
 */

import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'
import { fileStorageManager } from '@/lib/file-storage/manager'

const base = {
  filename: 'dusk.webp',
  content: Buffer.from('bytes'),
  contentType: 'image/webp',
  subfolder: 'imported' as const,
}

beforeEach(() => {
  jest.clearAllMocks()
})

it('files a project-less import under imported/<folder>/ when asked', async () => {
  await writeLibraryFileBytes({ ...base, folderPath: '/story-backgrounds/', keepFolderInUploads: true })
  expect(writeUserUploadToMountStore).toHaveBeenCalledWith(expect.objectContaining({ subfolder: 'imported', folder: 'imported/story-backgrounds' }))
})

it('files it at imported/ for the root folder, or when not asked', async () => {
  await writeLibraryFileBytes({ ...base, folderPath: '/', keepFolderInUploads: true })
  expect(jest.mocked(writeUserUploadToMountStore).mock.calls[0][0]).not.toHaveProperty('folder')
  await writeLibraryFileBytes({ ...base, folderPath: '/story-backgrounds/' })
  expect(jest.mocked(writeUserUploadToMountStore).mock.calls[1][0]).not.toHaveProperty('folder')
})

it('sends a project file to its store\'s folder, never Uploads', async () => {
  await writeLibraryFileBytes({ ...base, projectId: 'p-1', folderPath: '/story-backgrounds/', keepFolderInUploads: true })
  expect(fileStorageManager.uploadFile).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p-1', folderPath: '/story-backgrounds/' }))
  expect(writeUserUploadToMountStore).not.toHaveBeenCalled()
})
