// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The deployment channel of the served page. One image serves production and
// the dev deployment; the dev container marks every page with
// <meta name="kofem-channel" content="dev"> at start
// (web/docker-entrypoint.d/30-kofem-channel.sh). Production and local builds
// carry no such tag.

export type Channel = "dev";

/** The channel `doc` is marked with, or null for production. */
export function pageChannel(doc: Document): Channel | null {
  const content = doc
    .querySelector<HTMLMetaElement>('meta[name="kofem-channel"]')
    ?.getAttribute("content");
  if (content === undefined || content === null) return null;
  if (content === "dev") return content;
  throw new Error(
    `This page is marked with the unknown deployment channel "${content}" (expected "dev").`,
  );
}
