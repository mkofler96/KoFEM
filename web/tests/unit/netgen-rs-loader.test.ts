// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The netgen-rs module is loaded once; a failed download or a failed
// instantiation is not kept, so the next mesh tries again.

import { expect, test } from "bun:test";
import { loadOnce } from "../../src/lib/netgenRs";

test("a loaded module is loaded once", async () => {
  let loads = 0;
  const load = loadOnce(() => Promise.resolve(++loads));
  expect(await load()).toBe(1);
  expect(await load()).toBe(1);
});

test("a failed download is tried again", async () => {
  let loads = 0;
  const load = loadOnce(() =>
    ++loads === 1
      ? Promise.reject(new Error("download"))
      : Promise.resolve(loads),
  );
  await expect(load()).rejects.toThrow("download");
  expect(await load()).toBe(2);
});

test("a failed instantiation is tried again", async () => {
  let loads = 0;
  const load = loadOnce(async () => {
    loads += 1;
    await Promise.resolve();
    if (loads === 1) throw new Error("instantiate");
    return loads;
  });
  await expect(load()).rejects.toThrow("instantiate");
  expect(await load()).toBe(2);
});
