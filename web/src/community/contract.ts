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
  note: string | null;
  model: string;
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
  picture: string | null;
}

export interface Design extends DesignSummary {
  /** Newest first; never empty. */
  versions: DesignVersion[];
}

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
export const LOCAL_SERVER = "http://127.0.0.1:4180";

export type ModelFormat = "step" | "stl";

/** The 3D format the page shows `path` as, or null when it cannot. */
export function modelFormat(path: string): ModelFormat | null {
  if (/\.(step|stp)$/i.test(path)) return "step";
  if (/\.stl$/i.test(path)) return "stl";
  return null;
}

export function isPicture(path: string): boolean {
  return /\.(png|jpe?g)$/i.test(path);
}

export function fileUrl(id: string, version: number, path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `${API_PATH}/designs/${encodeURIComponent(id)}/${version}/files/${encoded}`;
}

export function designUrl(id: string): string {
  return `/community/?design=${encodeURIComponent(id)}`;
}
