// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

/** In place of the workspace when it cannot start. */
export function StartError({ message }: { message: string }) {
  return (
    <p
      role="alert"
      style={{ margin: "48px auto", maxWidth: 480, padding: "0 16px" }}
    >
      {message}
    </p>
  );
}
