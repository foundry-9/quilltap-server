/**
 * A theme draft as the API answers with it, as types only: the shapes
 * `./service.ts` and `./operations.ts` build, and the editor (React and
 * Angular) reads. Nothing here reaches the server.
 *
 * @module lib/themes/drafts/types
 */

import type { ThemeTokensDocument } from '../engine/client';
import type { BundleFileUse } from '../engine/usage';
import type { ThemeFontConversion, ThemeImageConversion } from '../conversion.types';
import type { FontEmbedding, FontInfo, FontNameGuess, FontStyle } from '../font-info.types';

export interface DraftIssue {
  severity: 'error' | 'warning';
  message: string;
  /** The draft file it is in, when it is in one (Spec G decision 6). */
  file?: string;
  /** 1-based line in that file, where the engine knows it (custom CSS). */
  line?: number;
}

/** A draft's custom stylesheet as the editor reads it. */
export interface DraftStyles {
  /** The file `stylesPath` names. */
  path: string;
  /** Its text, or empty when the manifest names a file that is not there. */
  text: string;
  /** The content hash of the file, or `missing`; sent back with a save. */
  revision: string;
}

/** The result of opening an archive as a draft. */
export interface DraftImportResult {
  draft: DraftDetail;
  /** The id in the archive's theme.json. */
  bundleId: string;
  /** True when that id was taken and the draft has another. */
  idChanged: boolean;
}

export interface DraftSummary {
  id: string;
  name: string;
  /** ISO time of the newest file in the folder. */
  updatedAt: string;
  errorCount: number;
  warningCount: number;
}

export interface DraftDetail {
  id: string;
  /** The parsed theme.json, or null when it does not parse. */
  manifest: Record<string, unknown> | null;
  /** The parsed tokens document, or null when it is missing or does not parse. */
  tokens: ThemeTokensDocument | null;
  /** The content hash of the tokens file, or `missing`. */
  revision: string;
  /** The draft folder's `qtap://` address. */
  uri: string;
  /** The store holding the draft folder (Quilltap General), for a link to it in the Scriptorium. */
  mountPointId: string;
  /** The parts the editor cannot change yet, compiled by the server (empty when invalid). */
  compiled: { fontFaces: string; icons: string; custom: string };
  /** The manifest's subsystem overrides, image paths resolved to the draft's asset URLs. */
  subsystems: Record<string, DraftSubsystemOverride>;
  issues: DraftIssue[];
  updatedAt: string;
  /** The manifest version asset URLs carry, when the manifest names one. */
  version: string | null;
  /** Every image file in the draft (what an image token may name, Spec E decision 10). */
  images: DraftImageFile[];
  /** The content hash of theme.json, sent back with every manifest edit (Spec F decision 6). */
  manifestRevision: string;
  /** Every file in the draft, with its size and what uses it. */
  files: DraftFile[];
  /** The draft against the bundle's limits. */
  totals: DraftTotals;
  /** The custom stylesheet, or null when the manifest names none. */
  styles: DraftStyles | null;
}

/** What a file in a draft is, by its extension and place. */
export type DraftFileKind = 'manifest' | 'tokens' | 'styles' | 'font' | 'licence' | 'image' | 'other';

/** One file in a draft. */
export interface DraftFile {
  path: string;
  size: number;
  kind: DraftFileKind;
  /** Everything that refers to it (Spec F §0.1). */
  users: BundleFileUse[];
  /** The same, in words. */
  usedBy: string[];
  /** A font or image file nothing refers to: kept in the draft, left out at install. */
  unused: boolean;
  /** For a font file, what the font says it is (null when it cannot be read). */
  font?: DraftFontFacts | null;
}

/** What a font file says about itself (read from its tables, Spec F decision 1). */
export interface DraftFontFacts {
  family: string;
  weight: string;
  style: FontStyle;
  variable: boolean;
  embedding: FontEmbedding;
  licence: string | null;
  licenceUrl: string | null;
}

export interface DraftTotals {
  files: number;
  bytes: number;
  limits: { files: number; bytes: number; fileBytes: number };
}

/** One image file in a draft. */
export interface DraftImageFile {
  /** Path inside the draft (`textures/paper.webp`). */
  path: string;
  /** Its media type (`image/webp`). */
  type: string;
  /** Where the draft serves it at its version, or null when the draft is not valid enough to serve. */
  url: string | null;
}

/** One subsystem override as the preview applies it. */
export interface DraftSubsystemOverride {
  name?: string;
  description?: string;
  thumbnail?: string;
  backgroundImage?: string;
}

export interface DraftInstallResult {
  themeId: string;
  /** The version installed. */
  version: string;
  /** The draft's version after the bump. */
  draftVersion: string;
  conversion: Pick<ThemeImageConversion, 'converted' | 'reencoded' | 'skippedAnimated'>;
  /** Fonts converted to WOFF2 in the installed copy (original → new path). */
  fontConversion: ThemeFontConversion['converted'];
  /** Font and image files nothing uses, kept in the draft and left out of the install. */
  leftOut: string[];
}

/**
 * Which shape an export takes. `draft`: every file as stored, originals and
 * unused files included, to be opened again in an Atelier. `theme`: what an
 * install ships — WebP pictures, WOFF2 fonts, nothing unused — to be installed
 * and worn.
 */
export type DraftExportForm = 'draft' | 'theme';

/** What an uploaded font says it is, before it is added (writes nothing). */
export type UploadedFontReading =
  | { read: true; info: FontInfo }
  | { read: false; reason: string; guess: FontNameGuess; format: FontInfo['format'] | null };
