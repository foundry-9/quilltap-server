/**
 * Document Editing Module
 *
 * Foundation layer for Scriptorium Phase 3.3 editing tools.
 * Provides path resolution, diacritics normalization, markdown parsing,
 * and single-file re-indexing.
 *
 * @module doc-edit
 */

export {
  findAllMatches,
  findUniqueMatch,
  type DiacriticsMatchOptions,
  type MatchTier,
  type UniqueMatchResult,
} from './diacritics';

export {
  TYPOGRAPHIC_FOLDINGS,
  foldTypographicChar,
} from './typographic-folding';

export {
  resolveDocEditPath,
  canonicaliseDocEditPath,
  readFileWithMtime,
  writeFileWithMtimeCheck,
  statResolvedFile,
  readResolvedFileBytes,
  moveResolvedFile,
  moveResolvedFolder,
  deleteResolvedFile,
  assertDiskEntryInStore,
  getAccessibleMountPoints,
  isTextFile,
  resolveSelfVaultMountPointId,
  resolveMountPointRef,
  SELF_VAULT_TOKEN,
  PathResolutionError,
  type AccessibleMountPoint,
  type AccessibleMountPointsQuery,
  type DocEditScope,
  type PathResolutionContext,
  type ResolvedPath,
  type ResolvedFileStat,
} from './path-resolver';

export {
  parseFrontmatter,
  readFrontmatter,
  isBrokenFrontmatter,
  describeBrokenFrontmatter,
  FrontmatterUnreadableError,
  serializeFrontmatter,
  updateFrontmatterInContent,
  parseHeadingTree,
  findHeadingSection,
  readHeadingContent,
  replaceHeadingContent,
  type ParsedFrontmatter,
  type FrontmatterRead,
  type HeadingInfo,
} from './markdown-parser';

export {
  coercePolicyBool,
  policyFromFrontmatterData,
  policyFor,
  CLOSED_DOCUMENT_POLICY,
  DEFAULT_DOCUMENT_POLICY,
  type DocumentPolicy,
} from './document-policy';

export {
  generateUnifiedDiff,
  formatAutosaveNotification,
} from './unified-diff';

export {
  QTAP_URI_SCHEME,
  isQtapUri,
  parseQtapUri,
  formatQtapUri,
  formatDocStoreUri,
  formatScopedUri,
  formatSelfUri,
  QtapUriError,
  type QtapUriParts,
  type QtapUriErrorCode,
} from './qtap-uri';

export {
  reindexSingleFile,
} from './reindex-file';
