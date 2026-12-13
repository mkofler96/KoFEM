## Summary

<!-- What does this PR change, and why? -->

<!-- Linear is the tracker. Replace nn with the issue number; merging closes it. -->

Fixes KOF-

## Interactive review

<!-- kofem-pr-head: FULL_HEAD_SHA -->

`kof-nn-review-<short sha>.html` in [KOF-nn](https://linear.app/kofem/issue/KOF-nn)'s Resources.

## Key Changes

<!-- Bullet list of the concrete changes, grouped by area (engine / crates / web / docs). -->

## Notable Implementation Details

<!-- Design decisions, trade-offs, and anything a reviewer would otherwise have to reverse-engineer from the diff. -->

## Sources

<!-- Every paper, book, standard, website or other implementation the diff relies on: what relies on it, the exact equation or section, and an open link (or "closed"). Write "None" with the reason if nothing does. -->

## Checklist

- [ ] **No silent fallbacks** — no code path in this PR substitutes a plausible default (`x ?? someValue`, `x || someValue`, `parseFloat(x) || n`, empty `catch`, no-op stub) when data is missing, invalid, or mismatched, instead of raising a clear error. Genuinely optional fields carry an `eslint-disable` comment with a justification.
- [ ] Every input accepted by the UI or an API is actually consumed downstream
- [ ] All applicable solver paths covered (solid / shell / coupled), or N/A
- [ ] **Sources:** every paper, book, standard or other implementation the change relies on is listed above and cited where it is used, or N/A
- [ ] Review HTML for the current head is in the Linear issue's Resources and referenced above, or N/A with the reason
- [ ] **Product principle:** every new notice, setting or warning changes a decision the user makes; displayed text is minimal, with explanations on hover, or N/A
- [ ] **UI change:** the review HTML holds before/after screenshots at desktop and phone width, or N/A
