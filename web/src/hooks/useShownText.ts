// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { useIntlTag } from "../i18n/useLocale";
import { shownText, storedText } from "../i18n/numbers";

/**
 * A number field bound to stored text (KOF-622): it shows that text in the
 * language's format (shownText) until the user types, then what they type,
 * until the field loses focus. Every edit is stored in the form every
 * language reads (storedText).
 */
export function useShownText(
  stored: string,
  store: (text: string) => void,
): { value: string; onChange(text: string): void; onBlur(): void } {
  const intl = useIntlTag();
  const [draft, setDraft] = useState<string | null>(null);
  return {
    value: draft ?? shownText(stored, intl),
    onChange(text) {
      setDraft(text);
      store(storedText(text, intl));
    },
    onBlur() {
      setDraft(null);
    },
  };
}
