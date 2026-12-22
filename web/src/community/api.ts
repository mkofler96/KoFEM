// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { API_PATH, type Design, type DesignSummary } from "./contract";

async function failureOf(response: Response): Promise<Error> {
  const text = await response.text();
  try {
    const { error } = JSON.parse(text) as { error?: unknown };
    if (typeof error === "string") return new Error(error);
  } catch {
    // Not the community server's answer: the dev server's, which gives up
    // with an empty page when nothing listens behind it.
  }
  return new Error(
    `The community server does not answer (HTTP ${response.status}). Start it with "just community".`,
  );
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${API_PATH}/designs${path}`, init);
  if (!response.ok) throw await failureOf(response);
  return response;
}

export async function listDesigns(): Promise<DesignSummary[]> {
  return (await (await request("")).json()) as DesignSummary[];
}

export async function getDesign(id: string): Promise<Design> {
  return (await (await request(`/${encodeURIComponent(id)}`)).json()) as Design;
}

export async function deleteDesign(id: string): Promise<void> {
  await request(`/${encodeURIComponent(id)}`, { method: "DELETE" });
}
