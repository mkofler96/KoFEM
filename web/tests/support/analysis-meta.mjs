// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The analysis file keeps its JSON in the VTU's "KoFEM" field array, base64
// with a 4-byte length header. Tests that check how a hand-edited or older
// file is read change that JSON here.

// `saved` (an analysis file's text) with its JSON passed through `change`,
// which edits the parsed object in place.
export function editMeta(saved, change) {
  const match = saved.match(/(Name="KoFEM"[^>]*>)([\s\S]*?)(<\/DataArray>)/);
  if (match === null) throw new Error("the file has no KoFEM field array");
  const bytes = Buffer.from(match[2].trim(), "base64");
  const meta = JSON.parse(bytes.subarray(4).toString("utf8"));
  change(meta);
  const json = Buffer.from(JSON.stringify(meta), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  // The array's tuple count is the JSON's byte length, as the app writes it.
  const open = match[1].replace(
    /NumberOfTuples="\d+"/,
    `NumberOfTuples="${json.length}"`,
  );
  return saved.replace(
    match[0],
    `${open}\n${Buffer.concat([header, json]).toString("base64")}\n${match[3]}`,
  );
}
