// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from "./LoadingStatus.module.css";

/** What is being loaded, beside a spinner. Where it stands is the caller's. */
export function LoadingStatus({
  text,
  className,
  testId,
}: {
  readonly text: string;
  readonly className: string;
  readonly testId: string;
}) {
  return (
    <p
      className={`${styles.loading} ${className}`}
      role="status"
      data-testid={testId}
    >
      <span className={styles.spinner} aria-hidden="true" />
      {text}
    </p>
  );
}
