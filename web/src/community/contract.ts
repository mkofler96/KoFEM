// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the community's server (community/) stores and sends, shared by the
// server, the export tool and the page.

export interface DesignPart {
  /** The part's name in the STEP file, which is how the 3D view finds it. */
  name: string;
  quantity: number;
  material: string | null;
  /** How it is made, for example "3D print"; null when not stated. */
  process: string | null;
  bought: boolean;
  /** Paths of this part's own files within the version. */
  files: string[];
}

export interface DesignFile {
  path: string;
  size: number;
  sha256: string;
}

export interface DesignVersion {
  number: number;
  createdAt: string;
  /** What changed since the version before. */
  note: string | null;
  /** The file the 3D view shows. */
  model: string;
  /** A PNG or JPEG of the design, for the list. */
  picture: string | null;
  parts: DesignPart[];
  files: DesignFile[];
}

export interface DesignSummary {
  id: string;
  title: string;
  description: string;
  artifactUrl: string | null;
  licence: string | null;
  updatedAt: string;
  /** Also the newest version's number. */
  versionCount: number;
  /** The newest version's picture. */
  picture: string | null;
}

export interface Design extends DesignSummary {
  /** Newest first; never empty. */
  versions: DesignVersion[];
}

/** What an upload says about its files. */
export interface DesignManifest {
  title: string;
  description: string;
  artifactUrl: string | null;
  licence: string | null;
  note: string | null;
  model: string;
  picture: string | null;
  parts: DesignPart[];
}

export interface UploadResult {
  id: string;
  version: number;
  /** False when the design's newest version already holds exactly this. */
  created: boolean;
}

export const API_PATH = "/community/api";

export type ModelFormat = "step" | "stl";

/** The 3D format the page shows `path` as, or null when it cannot. */
export function modelFormat(path: string): ModelFormat | null {
  if (/\.(step|stp)$/i.test(path)) return "step";
  if (/\.stl$/i.test(path)) return "stl";
  return null;
}

/** Whether `path` is a picture the list can show. */
export function isPicture(path: string): boolean {
  return /\.(png|jpe?g)$/i.test(path);
}

/** The address of one stored file. */
export function fileUrl(id: string, version: number, path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `${API_PATH}/designs/${encodeURIComponent(id)}/${version}/files/${encoded}`;
}

/** The address of a design's page. */
export function designUrl(id: string): string {
  return `/community/?design=${encodeURIComponent(id)}`;
}
