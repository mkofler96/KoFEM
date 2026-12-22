// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A file Load analysis cannot read as KoFEM's at all (KOF-632): not a VTU,
// no KoFEM block or an unreadable one, another format's marker, no mesh
// piece, or a ZIP without a readable problem-report manifest. The user is
// told "Not a KoFEM file"; the reader's reason is kept as the detail. A
// KoFEM file refused for a reason the user acts on (a newer version, an
// invalid entry) throws a plain Error with that reason instead.
export class NotKofemFileError extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = "NotKofemFileError";
  }
}
