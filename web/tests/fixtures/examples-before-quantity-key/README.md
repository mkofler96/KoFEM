<!--
SPDX-FileCopyrightText: 2026 Michael Kofler
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Example files written before the hand check's quantity key

`tie-patch-test.vtu` is the published `examples/gallery/site/tie-patch-test.vtu`
as it was before KOF-555: its `handCheck` block names the quantity only by its
English text, with no `quantityKey`. `web/tests/unit/hand-check-quantity.test.ts`
opens it to check that such a file still shows its quantity translated. It is a
copy of a released file, never regenerated.
