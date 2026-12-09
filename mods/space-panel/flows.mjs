// Reads the state files in ~/.claude/flow/ for the space cards' progress bars: /flow's
// (<KEY or branch>.md) and pr-review / pr-resolve / code-review's (<kind>-<repo>-<n>.md).
//   node flows.mjs <dir>  ->  [{ kind, key, title, step, name, round, done, skip, risk, repo, worktree, branch, space, at }]
// Only the head of each file is read: line 1 "# KEY: title", "step: 5 break (round 1)" or
// "step: done", "kind: pr-resolve" (none = flow), "skip: 5 6", "risk: ... repo: ... worktree: ...
// branch: ...", and "space: <id> <name>".
import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const dir = process.argv[2] || join(homedir(), ".claude", "flow");
const field = (text, name) => text.match(new RegExp(`(?:^|\\s)${name}:\\s*(\\S+)`, "m"))?.[1] ?? null;
const out = [];
let files = [];
try { files = readdirSync(dir).filter((f) => f.endsWith(".md")); } catch {}
for (const f of files) {
  try {
    const p = join(dir, f);
    const text = readFileSync(p, "utf8").split("\n").slice(0, 12).join("\n");
    const head = text.match(/^#\s*([^:\n]+?)(?::\s*(.*))?$/m);
    const step = text.match(/^step:\s*(done|(\d+)\s*([^(\n]*?)\s*(?:\(round\s*(\d+)\))?)\s*$/im);
    if (!step) continue;
    const worktree = field(text, "worktree");
    out.push({
      file: p, key: head?.[1]?.trim() || f.replace(/\.md$/, ""), title: head?.[2]?.trim() ?? "",
      done: step[1].toLowerCase() === "done", step: step[2] ? Number(step[2]) : 8,
      name: step[3]?.trim() ?? "", round: step[4] ? Number(step[4]) : 0,
      risk: field(text, "risk"), repo: field(text, "repo"), branch: field(text, "branch"),
      worktree: worktree?.replace(/^~(?=[\\/])/, homedir()) ?? null,
      space: text.match(/^space:\s*(\S+)/m)?.[1] ?? null,
      kind: text.match(/^kind:\s*([\w-]+)/m)?.[1]?.toLowerCase() ?? "flow",
      skip: (text.match(/^skip:\s*([\d ,]+)/m)?.[1] ?? "").split(/[\s,]+/).filter(Boolean).map(Number),
      at: statSync(p).mtimeMs,
    });
  } catch {}
}
// A pr-resolve run is over only when its PR is: the file's "step: done" can come before a reviewer's
// next round. Each run's PR is checked live (open threads, changes requested, merged or closed),
// cached for 2 minutes. Merged, closed, or done with nothing left: gone. Open with anything left: not done.
const LIVE_MS = 120000;
const CACHE = join(homedir(), ".cache", "herdr-app", "pr-live.json");
function livePrs(runs) {
  let cache = {};
  try { cache = JSON.parse(readFileSync(CACHE, "utf8")); } catch {}
  const want = runs.filter((f) => !cache[f.pr.id] || Date.now() - cache[f.pr.id].at > LIVE_MS);
  if (want.length) {
    const q = want.map((f, i) => `p${i}: repository(owner: "${f.pr.owner}", name: "${f.pr.repo}") { pullRequest(number: ${f.pr.number}) {
      state reviewDecision reviewThreads(first: 100) { nodes { isResolved } } } }`).join("\n");
    try {
      const env = { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}` };
      const data = JSON.parse(execFileSync("gh", ["api", "graphql", "-f", `query={ ${q} }`], { encoding: "utf8", timeout: 20000, env })).data ?? {};
      want.forEach((f, i) => {
        const pr = data[`p${i}`]?.pullRequest;
        if (pr) cache[f.pr.id] = { at: Date.now(), state: pr.state, changes: pr.reviewDecision === "CHANGES_REQUESTED",
          left: (pr.reviewThreads?.nodes ?? []).filter((n) => !n.isResolved).length };
      });
      mkdirSync(join(homedir(), ".cache", "herdr-app"), { recursive: true });
      writeFileSync(CACHE, JSON.stringify(cache));
    } catch {}
  }
  return cache;
}
const runs = out.map((f) => {
  if (f.kind !== "pr-resolve") return null;
  const number = f.key.match(/#(\d+)$/)?.[1] ?? f.file.match(/-(\d+)\.md$/)?.[1];
  const full = (f.repo ?? f.key.split("#")[0]).trim();
  if (!number || !full) return null;
  const [owner, repo] = full.includes("/") ? full.split("/") : ["ripplepoint", full];
  f.pr = { id: `${owner}/${repo}#${number}`, owner, repo, number: Number(number) };
  return f;
}).filter(Boolean);
if (runs.length) {
  const live = livePrs(runs);
  for (const f of runs) {
    const l = live[f.pr.id];
    delete f.pr;
    if (!l) continue;
    f.live = { state: l.state, left: l.left, changes: l.changes };
    const open = l.state === "OPEN", more = l.left > 0 || l.changes;
    if (!open || (f.done && !more)) f.gone = true;
    else if (f.done && more) { f.done = false; f.step = 1; f.name = "new review"; f.reopened = true; }
  }
}
// A flow whose space's Claude agents all started their session after the file last changed was
// left behind (a /clear, or the space moved on to other work): its bar goes. Resume keeps the id.
const bySpace = new Map();
for (const a of process.argv.slice(3)) {
  const [sp, sid] = a.split("=");
  if (sp && /^[\w-]+$/.test(sid ?? "")) bySpace.set(sp, [...(bySpace.get(sp) ?? []), sid]);
}
let projects = [];
try { projects = readdirSync(join(homedir(), ".claude", "projects")); } catch {}
const startOf = (sid) => {
  for (const p of projects) {
    try {
      const fd = openSync(join(homedir(), ".claude", "projects", p, `${sid}.jsonl`), "r");
      const buf = Buffer.alloc(16384);
      const n = readSync(fd, buf, 0, buf.length, 0);
      closeSync(fd);
      const t = buf.toString("utf8", 0, n).match(/"timestamp":"([^"]+)"/)?.[1];
      return t ? Date.parse(t) : null;
    } catch {}
  }
  return null;
};
for (const f of out) {
  const sids = f.space && !f.done && !f.gone ? bySpace.get(f.space) : null;
  if (!sids?.length) continue;
  const starts = sids.map(startOf);
  if (starts.every((t) => t && t > f.at + 60000)) f.gone = true;
}
console.log(JSON.stringify(out));
