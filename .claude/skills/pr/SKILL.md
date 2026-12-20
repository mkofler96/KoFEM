---
name: pr
description: "Open or write a KoFEM pull request that is fast to review: a diagram or diff sketch of the key change, before/after proof that it fixes the problem, and the merge danger. Use when opening a PR, writing or rewriting a PR body, or asked to 'make a PR' for a Linear issue."
license: MIT
metadata:
  upstream: "https://github.com/mattpocock/skills/tree/main/skills/engineering/pr"
  credits:
    skill: show-me
    author: Dex Horthy
    organisation: Humanlayer
    url: "https://github.com/humanlayer/skills/blob/main/plugins/show-me/skills/show-me/SKILL.md"
---

# PR

A reviewer should understand the change from the Summary visual, trust it from
the Evidence, and judge the risk from Merge Danger, before opening the diff.

## Workflow

1. **Start** by moving the Linear issue to **In Progress**. Then branch from
   `develop`; the PR targets `develop` (see `AGENTS.md`).
2. **Capture the red run first.** Before changing code, run the test or repro
   that shows the problem on the base and save the trimmed output. If no test
   can show it, write one. A fix without a failing-then-passing run is a claim,
   not evidence.
3. Make the change, then run the repo checks for the areas you touched
   (`AGENTS.md` → Build and checks). Re-run the step-2 test and save the green
   output.
4. **Build the review HTML before the PR, not after review.** Every PR gets
   one self-contained, static HTML page with its evidence, published as the
   PR's `Review` artifact (the pull request's **Artifacts** tab). See
   [Review HTML](#review-html). If a user can see the change, it must hold
   before/after screenshots taken with Playwright (the `run` skill, or
   `web/tests/*.spec.ts` patterns) at desktop and phone width (about 1440
   and 390 px), the "before" from `develop`. Look at each screenshot; they
   have found layout bugs that the tests did not.
5. Write the body with the template below and open the PR against `develop`.
   Title: imperative, user-facing, no issue key. Do not touch `CHANGELOG.md`.
   Then publish the page from step 4 for the PR's head right away (see
   [Review HTML](#review-html), steps 3 and 4), before you report the PR as
   ready. If publishing fails, replace the `## Review` section's line with
   `Not published: <reason>`, mark its checklist item N/A with the reason,
   and send the file to the user.
6. **After every push**, publish the page again for the new head (see
   [Review HTML](#review-html), steps 3 and 4). Do this for every push,
   including a merge or a fix that seems not to change the evidence: each
   version names the commit it shows.

## Template

~~~markdown
## Summary

<one or two sentences: what changes for the user, and why>

<diagram, diff-sketch, or tree>

Fixes KOF-nn

## Evidence

**Before** (`develop` @ <short sha>): <failing test / wrong output>

```text
<command>
<trimmed output showing the failure>
```

**After** (this branch):

```text
<same command>
<trimmed output showing the pass>
```

<checks run: e.g. `just check && just test-web && just test-e2e` — pass>

## Review

The `Review` artifact in this PR's Artifacts tab, for the head commit.

## Key Changes

- **engine:** …
- **web:** …

## Sources

- <what in the diff relies on it>: <author, title, year, equation or section> — <open link>

## Merge Danger

**Door:** <one-way or two-way>

<optional: description>

**Blast Radius:** <one word>

<optional: what could break: solver paths, per-body materials, saved .kofem files, WASM exports, layout>

## Checklist

- [ ] **No silent fallbacks** — no code path substitutes a plausible default when data is missing, invalid, or mismatched, instead of raising a clear error.
- [ ] Every input accepted by the UI or an API is actually consumed downstream
- [ ] All applicable solver paths covered (solid / shell / coupled), or N/A
- [ ] **Sources:** every paper, book, standard or other implementation the change relies on is listed above and cited where it is used, or N/A
- [ ] The `Review` artifact is published for the current head, or N/A with the reason
- [ ] **Product principle:** every new notice, setting or warning changes a decision the user makes; displayed text is minimal, with explanations on hover, or N/A
- [ ] **UI change:** the review HTML holds before/after screenshots at desktop and phone width, or N/A
~~~

Write `Fixes KOF-nn` for every issue whose scope the PR delivers, even when
follow-ups are split into new issues. Write `Refs KOF-nn` for an issue that
stays open because work in its own scope remains; nothing closes it. For
that issue, add or update a `## Remaining` section in its description when
you open the PR: what is left, and links to the PRs that did the rest, this
one included. The PR that finishes the issue deletes the section and writes
`Fixes` (`Refs` if synced).

Before writing `Fixes`, check the issue's attachments with `get_issue`. If
one is a GitHub issue (`github.com/mkofler96/KoFEM/issues/…`), write
`Refs KOF-nn`: Linear would close the GitHub issue on merge, and only the
maintainer closes GitHub issues. Never write `Fixes #nn` or `Closes #nn`.

Keep the Checklist from `.github/pull_request_template.md` in sync with this
template if either changes.

## Sections

Skip all preambles and keep prose brief. Use KoFEM's domain language from
`AGENTS.md`: tessellation is for display; surface and volume meshes are FEM
discretisations. Say "body", "face", "BC group", "load group", "solid",
"shell", "coupled".

### Summary

Pick the smallest view that makes the key point clear.

- Show logic or an algorithm as pseudocode:

```text
on(save)
  if content is unchanged
    return cached result
  write new content
  return fresh result
```

- Show runtime control flow as a call tree:

```text
solver.worker onmessage("solve")
  routeSolve
  handleSolidSolve
    weldTies
    solveSolidInRust
      rustSolidBoundaryConditions
        groupDirichlet
```

- Show UI structure as a component tree, including state and module boundaries that matter:

```text
<StatusBar> (web/src/components/statusbar/StatusBar.tsx)
  useModelStore(loads, surfaceLoads)
  <LoadStat>
```

- Show file responsibility or a broad refactor as a shallow file tree:

```text
web/src/components/viewport/
├── BoundaryConditionLayer.tsx   # composes the layers below
├── BcFaceHighlights.tsx         # selected / pending / BC / load faces
└── LoadArrows.tsx               # face and nodal load arrows
```

- Show component interaction, control flow, or data flow with Mermaid:

```mermaid
sequenceDiagram
    participant UI
    participant Worker as solver.worker
    participant Fem as Rust module
    UI->>Worker: solve(model)
    Worker->>Fem: ElasticModel.startSolve(fixedDofs, forces)
    Fem-->>Worker: displacement, stress
    Worker-->>UI: results
```

- Use `diff` when the point is what changes and the surrounding shape already exists. Match the diff shape to the topic. **This is the preferred view for most bug fixes**: show the few lines that carry the fix, not the whole patch.

For a code change, quote only the decisive lines:

```diff
 VDir& vd = vdir[vi];
+if (vd.set[c] && vd.value[c] != value)
+  throw std::runtime_error("vertex " + std::to_string(vi) + " has conflicting BCs");
 vd.set[c] = true;
 vd.value[c] = value;
```

For a component change:

```diff
 <SessionPage>
   useSessionEvents()
   <SessionToolbar>
+    <RunSkillButton />
   <SessionTimeline>
+    <SkillResultCard />
```

For a file-layout change:

```diff
 src/
 ├── commands/
+│   └── show-me.ts       # expands the slash command
 ├── sessions/
-└── transport.ts
+└── transport/
+    ├── client.ts
+    └── stream.ts
```

For a call-tree or call-stack change:

```diff
 submitForm
   createSession
     persistPrompt
+    expandSkillMention
     launchAgent
-  navigateToSession
+  navigateToSession
+    subscribeToEvents
```

For a state or control-flow change:

```diff
 on(save)
-  write content
+  if content is unchanged
+    return cached result
+  write new content
+  invalidate cache
```

- Show the whole block when most of it is new, when omitted context would hide ownership or order, or when the user needs a copyable target shape:

```ts
function loadsSummary(nodalLoadDofs: number, faceLoads: number): string {
  // ...
}
```

#### Guidance

Place each visual next to the short text it supports. Keep only the calls,
files, props, states, and boundaries needed to answer the reviewer's question.

You may use one of these, you may use several, it is unlikely you will use all
of them. Use your judgement and don't overwhelm the reviewer.

### Evidence

Concrete evidence that the change works. Always show a before and after, and
name the base commit the "before" ran on.

Screenshots are S-tier when the change is visual, and required for any UI
change. Put them in the review HTML; do not rely on images in the PR body.
The PR body carries the trimmed text proof too, for GitHub readers.

Execution-based evidence is A-tier: test results, console output, solver logs.
Show the exact test that failed on `develop` and passes on the branch. Trim
output to the lines that prove the point; never paste a whole log.

For pure refactors, the evidence is that behaviour is unchanged: the same
specs pass before and after, plus a size or structure comparison
(`wc -l`, file tree).

For dead-code removal, show the search that proves nothing calls it, and the
green build and tests after removal.

Never claim a check passed that you did not run. If a check could not run in
your environment (e.g. no WASM build), say so in Evidence.

### Review HTML

One page per revision, holding the evidence a reviewer needs and nothing the
PR page already shows. It is the PR's only evidence record. Write its
content with the `kofem-operations:review-page` skill (template, worked
example, check script); if it is not installed, ask the user to run
`/plugin install kofem-operations@kofem-private`. Where that skill's template
has a script, leave the script out: step 1 wins.

1. **Write it.** One static UTF-8 `.html` file, saved in the scratchpad and
   never committed. Inline all CSS and embed images as `data:` URIs (JPEG
   keeps screenshots small). Artifacts must be static and self-contained:
   the publish is refused if the page has a `<script>`, so there are no
   scripts, event handlers or toggles. Show before and after side by side,
   desktop and phone one after the other, and fold long output in
   `<details>`, which needs no script. Inside `<pre>` and `<code>`, write
   `<` as `&lt;`, `[` as `&#91;` and `]` as `&#93;`: the same check refuses
   text that looks like markup or a code fence. Start with the first
   substantive section: no page header, PR stats, footer or files table,
   since the PR page shows those. It must read well at phone width.
2. **Fill it.** For each piece of evidence, say what the reader is looking at
   and what it proves, for example: "Auto-shell now detects the I-beam
   flanges as thin-walled (t/L = 0.04, below the 0.1 threshold). Left:
   previous solid mesh, 48k tets. Right: mixed CTRIA3+CTETRA, 3.1k elements,
   tip deflection within 2% of the solid reference." Include the red and
   green runs, the numbers that show the fix, and for a UI change the
   before/after screenshots side by side at both widths. Leave out progress
   narration, routine green-run screenshots and CI failure screenshots (those
   stay as the run's GitHub Actions artifact).
3. **Check it.** Open the file with Playwright and confirm that every image
   loads (`complete && naturalWidth > 0`) and that it reads well at 390 px.
4. **Publish it** as the PR's `Review` artifact, tied to the commit the
   evidence ran on (normally the head):

   ```bash
   jq -n --rawfile body review.html --arg sha "$(git rev-parse HEAD)" \
     '{type: "embedded_html", body: $body, commit_oid: $sha}' \
     | gh api -X PUT repos/mkofler96/KoFEM/pulls/<n>/artifacts/Review --input - \
     --jq '"\(.name) #\(.number) at \(.commit_oid)"'
   ```

   Always the name `Review`: publishing under the same name adds a version
   and keeps the earlier ones, each tied to its commit, so there is nothing
   to remove. A `403` names what the content check refused; fix the page
   (step 1) and publish again. `GET repos/mkofler96/KoFEM/pulls/<n>/artifacts`
   lists what the PR holds. The REST reference is
   <https://docs.github.com/en/rest/pulls/artifacts>.

The Artifacts tab is a GitHub preview: a reader turns it on once under
**Feature preview** → **Pull Request Artifacts**.

### Sources

List every paper, book, standard, website or other implementation that the
code, a test or a page in the diff relies on: an equation, an algorithm, a
reference value, a benchmark. Name it precisely enough to find the exact
place (equation, table, section or file at a commit), say which part of the
diff relies on it, and link an openly accessible copy (open access, author
copy, preprint, open repository). If the only copy is closed, say so instead
of a link; never link a copy that gets around a paywall or licence. The same
source must also be cited where the code uses it (`AGENTS.md` → Implementation).

Write `None` with the reason when nothing in the diff rests on an outside
source, for example UI wiring or a refactor that keeps the maths unchanged.
A source the PR only moves, unchanged, need not be listed.

```markdown
- `crates/kofem-fem/src/topology/filter.rs` density filter: Andreassen et al.,
  "Efficient topology optimization in MATLAB using 88 lines of code", 2011,
  their H and Hs — <open link to the authors' copy>
- `crates/kofem-fem/src/shell/element.rs` DKT bending: Batoz, Bathe & Ho,
  "A study of three-node triangular plate bending elements", 1980 — closed
  (publisher only)
```

### Merge Danger

Describe whether it's a one-way or two-way door. You can walk back through
two-way doors, but not one-way doors. A PR that is cheap to roll back is lower
risk. In KoFEM, one-way doors include: changing the saved `.kofem` file format,
removing a WASM export that published builds or examples rely on, and changing
default analysis settings that alter existing results.

The blast radius is the potential impact or scope of the changes introduced by
this PR. Consider all possibilities: which solver paths (solid, shell,
coupled), per-body materials, saved models, gallery examples, layout and mobile
width, and analytics.
