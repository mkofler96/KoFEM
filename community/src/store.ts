// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Designs and their versions in SQLite, their files by content hash beside
// it. A version never changes once stored.

import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  modelFormat,
  type Design,
  type DesignFile,
  type DesignManifest,
  type DesignPart,
  type DesignSummary,
  type DesignVersion,
  type UploadResult,
} from "../../web/src/community/contract";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS designs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    artifact_url TEXT UNIQUE,
    licence TEXT
  );
  CREATE TABLE IF NOT EXISTS versions (
    design_id TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    note TEXT,
    model TEXT NOT NULL,
    picture TEXT,
    parts TEXT NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (design_id, number)
  );
  CREATE TABLE IF NOT EXISTS files (
    design_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    path TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    PRIMARY KEY (design_id, version, path),
    FOREIGN KEY (design_id, version)
      REFERENCES versions(design_id, number) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS files_by_hash ON files (sha256);
`;

const SUMMARY = `
  SELECT d.id, d.title, d.description, d.artifact_url AS artifactUrl,
    d.licence, v.created_at AS updatedAt, v.number AS versionCount, v.picture
  FROM designs d JOIN versions v ON v.design_id = d.id AND v.number =
    (SELECT MAX(number) FROM versions WHERE design_id = d.id)
`;

interface VersionRow {
  number: number;
  createdAt: string;
  note: string | null;
  model: string;
  picture: string | null;
  parts: string;
}

const sha256 = (bytes: Uint8Array | string) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

// FILE_NAME(name, time_stamp, …) in a STEP file's header (ISO 10303-21): the
// moment of the export, which differs each time the same shape is exported.
const STEP_TIME = /(FILE_NAME\s*\(\s*'(?:[^']|'')*'\s*,\s*)'[^']*'/;

/** A hash of what the file says, whenever it was exported. */
function contentHash(path: string, bytes: Uint8Array): string {
  if (modelFormat(path) !== "step") return sha256(bytes);
  const text = Buffer.from(bytes).toString("latin1");
  const headerEnd = text.indexOf("ENDSEC;");
  if (headerEnd === -1) return sha256(bytes);
  const header = text.slice(0, headerEnd).replace(STEP_TIME, "$1''");
  return sha256(header + text.slice(headerEnd));
}

export class DesignStore {
  private readonly db: Database;
  private readonly blobs: string;

  constructor(folder: string) {
    this.blobs = join(folder, "blobs");
    // The maintainer's own designs: readable by their account only.
    mkdirSync(this.blobs, { recursive: true, mode: 0o700 });
    this.db = new Database(join(folder, "community.sqlite"), { strict: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  list(): DesignSummary[] {
    return this.db
      .query<DesignSummary, []>(
        `${SUMMARY} ORDER BY updatedAt DESC, d.rowid DESC`,
      )
      .all();
  }

  get(id: string): Design | null {
    const summary = this.db
      .query<DesignSummary, [string]>(`${SUMMARY} WHERE d.id = ?`)
      .get(id);
    if (!summary) return null;
    const versions = this.db
      .query<VersionRow, [string]>(
        `SELECT number, created_at AS createdAt, note, model, picture, parts
         FROM versions WHERE design_id = ? ORDER BY number DESC`,
      )
      .all(id)
      .map((row): DesignVersion => ({
        ...row,
        parts: JSON.parse(row.parts) as DesignPart[],
        files: this.db
          .query<DesignFile, [string, number]>(
            `SELECT path, size, sha256 FROM files
               WHERE design_id = ? AND version = ? ORDER BY rowid`,
          )
          .all(id, row.number),
      }));
    return { ...summary, versions };
  }

  /** The path on disk of one stored file, or null when there is none. */
  file(id: string, version: number, path: string): string | null {
    const row = this.db
      .query<{ sha256: string }, [string, number, string]>(
        `SELECT sha256 FROM files
         WHERE design_id = ? AND version = ? AND path = ?`,
      )
      .get(id, version, path);
    return row && join(this.blobs, row.sha256);
  }

  /**
   * Stores an upload: a new version of the design exported from the same
   * artifact before, else a new design. An upload that matches the newest
   * version adds nothing.
   */
  add(
    manifest: DesignManifest,
    uploads: ReadonlyMap<string, Uint8Array>,
  ): UploadResult {
    const files = [...uploads].map(([path, bytes]) => ({
      path,
      bytes,
      sha256: sha256(bytes),
    }));
    const { note, ...described } = manifest;
    const content = sha256(
      JSON.stringify([
        described,
        files.map(({ path, bytes }) => [path, contentHash(path, bytes)]).sort(),
      ]),
    );
    return this.db.transaction((): UploadResult => {
      const known =
        manifest.artifactUrl === null
          ? null
          : this.db
              .query<{ id: string; number: number; content: string }, [string]>(
                `SELECT d.id, v.number, v.content
                 FROM designs d JOIN versions v ON v.design_id = d.id
                 WHERE d.artifact_url = ? ORDER BY v.number DESC LIMIT 1`,
              )
              .get(manifest.artifactUrl);
      if (known?.content === content)
        return { id: known.id, version: known.number, created: false };

      // Before the rows that name them, so a row never points at nothing.
      for (const file of files) this.writeBlob(file.sha256, file.bytes);

      const id = known ? known.id : crypto.randomUUID();
      const version = known ? known.number + 1 : 1;
      this.db
        .query(
          `INSERT INTO designs (id, title, description, artifact_url, licence)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET title = excluded.title,
             description = excluded.description, licence = excluded.licence`,
        )
        .run(
          id,
          manifest.title,
          manifest.description,
          manifest.artifactUrl,
          manifest.licence,
        );
      this.db
        .query(
          `INSERT INTO versions
             (design_id, number, created_at, note, model, picture, parts, content)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          version,
          new Date().toISOString(),
          note,
          manifest.model,
          manifest.picture,
          JSON.stringify(manifest.parts),
          content,
        );
      const insert = this.db.query(
        `INSERT INTO files (design_id, version, path, size, sha256)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const file of files)
        insert.run(id, version, file.path, file.bytes.byteLength, file.sha256);
      return { id, version, created: true };
    })();
  }

  /** Deletes a design with all its versions; false when there is none. */
  remove(id: string): boolean {
    const hashes = this.db
      .query<{ sha256: string }, [string]>(
        "SELECT DISTINCT sha256 FROM files WHERE design_id = ?",
      )
      .all(id);
    const { changes } = this.db
      .query("DELETE FROM designs WHERE id = ?")
      .run(id);
    const stillUsed = this.db.query("SELECT 1 FROM files WHERE sha256 = ?");
    for (const { sha256: hash } of hashes)
      if (!stillUsed.get(hash)) unlinkSync(join(this.blobs, hash));
    return changes > 0;
  }

  private writeBlob(hash: string, bytes: Uint8Array): void {
    const path = join(this.blobs, hash);
    if (existsSync(path)) return;
    // Renamed into place, so an interrupted write never passes for the file.
    writeFileSync(`${path}.part`, bytes);
    renameSync(`${path}.part`, path);
  }
}
