---
name: review-page
description: Write the review HTML for a KoFEM pull request, published as the PR's `Review` artifact. Starts from a template, follows a worked example (KOF-559), and checks the page with a script before publishing. Use whenever you build or revise a PR's review HTML, including from the pr skill.
---

# Review page

The reviewer should know in one minute what changed, whether anything waits on them, and why to trust it. They should get that from drawings of the part and the user's view of the change, not from logs. The page for KOF-559 is the model to copy: [references/kof-559-review.html](references/kof-559-review.html). Open it before you start.

The `pr` skill says when a page is due and how to publish it as the PR's `Review` artifact. This skill covers what goes on the page.

## 1. Start from the template

Copy [assets/template.html](assets/template.html) to the scratchpad as `review.html`. It has the review palette and ready styles for status cards, figures with captions, a legend, before/after tables, the user's message, folded test output and options. Replace every `‹…›` placeholder. Delete the sections and cards this PR does not need. Add a section when the PR needs one.

Keep the page light (`color-scheme: light`): a page that follows the OS into dark mode loses its red and green.

Keep it static. GitHub refuses an artifact with a `<script>`, so there are no event handlers, toggles or sliders: put before and after side by side, desktop and phone one after the other, and fold long output in `<details>`.

## 2. What the page holds, in this order

1. **In one minute.** Two or three sentences on what changed for the user. Then say plainly whether anything waits on the reviewer: "Nothing in this PR waits on you", or "One decision waits on you: section 5". Then one status card per outcome: `done` for what the issue asked, `bug fixed` for a defect found on the way, `your call` for an open question.
2. **The model or mechanism.** A drawing of the part, load case or algorithm the change is about, in the user's words (body, face, shell, solid, BC group). Draw the real geometry with its real dimensions. Use the `figures` skill for anything that shows a part, its mesh, supports, loads or dimensions.
3. **Before and after, side by side.** The same drawing or screenshot on `develop` and on the branch, with the defect in red and the measured number in the caption ("stays at y = 1.0, so the base sheet sticks 0.5 mm past wall Y's mid-plane"). For a UI change, use Playwright screenshots at desktop and phone width, embedded as `data:` JPEG.
4. **What it meant for a user.** The steps that led there, the exact message or result they got on `develop`, and a table of cases: `develop` against this PR. Always include the row "any model that worked before", with how you know its results did not change.
5. **Side questions the issue raised**, each with what you measured and what you did about it.
6. **The question left for the reviewer**, if any: two to four options, each with what the user sees, the work and the risk, and one marked recommended.
7. **Checks run.** Commands and results, one line each.

Put red and green test output in `<details>` under the claim it backs. It is the proof, not the story.

## 3. Write so it can be trusted

- Every figure has a caption that says what the reader is looking at and what it proves. A figure without one is decoration.
- Numbers are measured. Say where an exaggeration is only for the drawing ("the red sliver is exaggerated in width; the 0.5 mm offset is the measured one").
- When a revision corrects an earlier one, say so on the page ("Correction to the first version of this page: …").
- Plain words, short sentences, no progress narration ("First I looked at…"). Say "I measured", not "it seems".
- Leave out what the PR page already shows: no `<h1>`, page header, PR stats, file table or footer.

## 4. Check it and look at it

Run the check from a directory where Playwright resolves (any cloud session; locally, KoFEM's `web/`):

```bash
node .claude/skills/review-page/scripts/check-page.mjs <scratchpad>/review.html
```

It fails on: a file over 5 MB, a placeholder left in, a script, an event handler or a `javascript:` URL, any network request, an image that does not load, a console error, horizontal scrolling at 390 px, an own header or `<h1>`, no figure, and a figure without a caption. Then it saves `desktop.png` and `phone.png` next to the page.

Passing the script is not enough. Open both screenshots and read the page as the reviewer would. Fix labels that overlap, drawings that are too small to read at phone width, and captions that do not match the drawing. Then publish it with the `pr` skill.
