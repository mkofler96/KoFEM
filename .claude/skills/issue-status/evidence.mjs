#!/usr/bin/env node
// Collects what GitHub knows about Linear issues: branches named after them,
// open and closed PRs that mention them, and develop commits that say
// `Fixes` or `Refs` for them. Linear's side comes from the Linear MCP; this
// script only reads GitHub, through `gh api` (REST; GraphQL is blocked in
// cloud sessions).
//
//   node .claude/skills/issue-status/evidence.mjs KOF-491 KOF-456 ...
//   node .claude/skills/issue-status/evidence.mjs --days 45 --json KOF-528
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
let repo = "mkofler96/KoFEM";
let days = 30;
let json = false;
const keys = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--repo") repo = args[++i];
  else if (a === "--days") days = Number(args[++i]);
  else if (a === "--json") json = true;
  else if (/^KOF-\d+$/i.test(a)) keys.push(a.toUpperCase());
  else {
    console.error(`Unknown argument: ${a}`);
    process.exit(2);
  }
}
if (keys.length === 0 || !Number.isFinite(days)) {
  console.error("Usage: evidence.mjs [--repo owner/name] [--days N] [--json] KOF-123 [KOF-456 ...]");
  process.exit(2);
}

function api(path) {
  const out = execFileSync("gh", ["api", "--paginate", "--slurp", path], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return JSON.parse(out).flat();
}

function apiOne(path) {
  return JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8" }));
}

const keyNum = (k) => k.split("-")[1];
const mentions = (text, key) => new RegExp(`\\bKOF-${keyNum(key)}\\b`, "i").test(text ?? "");
const branchFor = (name, key) => new RegExp(`(^|/)kof-${keyNum(key)}(-|$)`, "i").test(name);

// "Fixes KOF-1, KOF-2" / "Refs KOF-3" -> how this text links the key.
function linkKind(text, key) {
  const kinds = new Set();
  const re = /\b(fixes|fixed|closes|closed|resolves|resolved|refs|part of)\b[:\s]+((?:KOF-\d+[\s,/&]*(?:and\s+)?)+)/gi;
  for (const m of (text ?? "").matchAll(re)) {
    if (!new RegExp(`\\bKOF-${keyNum(key)}\\b`, "i").test(m[2])) continue;
    kinds.add(/^(refs|part of)$/i.test(m[1]) ? "Refs" : "Fixes");
  }
  if (kinds.has("Fixes")) return "Fixes";
  if (kinds.has("Refs")) return "Refs";
  return mentions(text, key) ? "mention" : null;
}

const meta = apiOne(`repos/${repo}`);
const base = meta.default_branch;
const since = new Date(Date.now() - days * 864e5).toISOString();

const branches = api(`repos/${repo}/branches?per_page=100`);
const openPrs = api(`repos/${repo}/pulls?state=open&per_page=100`);
const closedPrs = api(`repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`).filter(
  (p) => p.updated_at >= since,
);
const commits = api(`repos/${repo}/commits?sha=${base}&since=${since}&per_page=100`);


const compareCache = new Map();
function compare(branch) {
  if (!compareCache.has(branch))
    compareCache.set(branch, apiOne(`repos/${repo}/compare/${base}...${encodeURIComponent(branch)}`));
  return compareCache.get(branch);
}
const subject = (c) => c.commit.message.split("\n")[0];
const issueBranches = branches.filter((b) => /(^|\/)kof-\d+/i.test(b.name));

const report = keys.map((key) => {
  const prMatch = (p) => mentions(`${p.title}\n${p.body}`, key) || branchFor(p.head.ref, key);
  const prInfo = (p) => ({
    number: p.number,
    title: p.title,
    branch: p.head.ref,
    state: p.merged_at ? "merged" : p.state,
    draft: p.draft,
    updated: p.updated_at,
    merged: p.merged_at,
    link: linkKind(`${p.title}\n${p.body}`, key),
  });
  const open = openPrs.filter(prMatch).map(prInfo);
  const closed = closedPrs.filter(prMatch).map(prInfo);
  const baseCommits = commits
    .filter((c) => mentions(c.commit.message, key))
    .map((c) => ({ sha: c.sha.slice(0, 7), date: c.commit.committer.date, subject: subject(c), link: linkKind(c.commit.message, key) }));

  const own = [];
  const onOtherBranches = [];
  for (const b of issueBranches) {
    const cmp = compare(b.name);
    if (branchFor(b.name, key)) {
      const last = cmp.commits.at(-1) ?? null;
      const pr = [...open, ...closed].find((p) => p.branch === b.name) ?? null;
      const otherIssues = new Set(
        cmp.commits.flatMap((c) => [...c.commit.message.matchAll(/\b(?:Fixes|Refs)\s+(KOF-\d+)/gi)].map((m) => m[1].toUpperCase())),
      );
      otherIssues.delete(key);
      own.push({
        name: b.name,
        ahead: cmp.ahead_by,
        behind: cmp.behind_by,
        lastCommit: last ? last.commit.committer.date : null,
        lastSubject: last ? subject(last) : null,
        pr: pr ? `#${pr.number} (${pr.state})` : "none",
        otherIssues: [...otherIssues],
      });
      continue;
    }
    const hits = cmp.commits.filter((c) => mentions(c.commit.message, key) && c.commit.committer.date >= since);
    if (hits.length)
      onOtherBranches.push({
        branch: b.name,
        commits: hits.map((c) => `${c.sha.slice(0, 7)} ${c.commit.committer.date.slice(0, 16)} [${linkKind(c.commit.message, key)}] ${subject(c)}`),
      });
  }
  return { key, branches: own, onOtherBranches, openPrs: open, closedPrs: closed, baseCommits };
});

if (json) {
  console.log(JSON.stringify({ repo, base, since, report }, null, 2));
  process.exit(0);
}

const d = (s) => (s ? s.slice(0, 16).replace("T", " ") : "-");
console.log(`# GitHub evidence (${repo}, base ${base}, since ${since.slice(0, 10)})\n`);
for (const r of report) {
  console.log(`## ${r.key}`);
  if (r.openPrs.length === 0 && r.branches.length === 0 && r.baseCommits.length === 0 && r.closedPrs.length === 0 && r.onOtherBranches.length === 0) {
    console.log("- nothing on GitHub in this window\n");
    continue;
  }
  for (const p of r.openPrs) console.log(`- OPEN PR #${p.number}${p.draft ? " (draft)" : ""} [${p.branch}] ${p.link ?? ""} updated ${d(p.updated)}: ${p.title}`);
  for (const b of r.branches)
    console.log(
      `- branch ${b.name}: +${b.ahead}/-${b.behind} vs ${base}, last ${d(b.lastCommit)} "${b.lastSubject}", PR ${b.pr}` +
        (b.otherIssues.length ? `, also carries ${b.otherIssues.join(", ")}` : ""),
    );
  for (const o of r.onOtherBranches) {
    console.log(`- work on another issue's branch ${o.branch}:`);
    for (const c of o.commits) console.log(`    ${c}`);
  }
  for (const p of r.closedPrs) console.log(`- ${p.state} PR #${p.number} ${p.link ?? ""} ${d(p.merged ?? p.updated)}: ${p.title}`);
  for (const c of r.baseCommits) console.log(`- ${base} ${c.sha} ${d(c.date)} [${c.link}] ${c.subject}`);
  console.log("");
}
