// node mods/spawn/test/jobs.mjs
import assert from "node:assert/strict";
import { jobOf, problem, spawnSpec } from "../jobs.js";

const env = { devRoot: "/dev", appHome: "/app" };
const form = (o) => ({ model: "opus", mode: "auto", target: "", flags: {}, ...o });
const cases = [
  ["review needs a PR or a sweep", "pr-review", form({}), "Give a PR, or pick --repo, --all or --requested", null],
  ["review requested", "pr-review", form({ flags: { requested: true, repo: ["m3"] } }), null,
    { name: "review requested", task: "/pr-review --repo=m3 --requested" }],
  ["review all, no hand-off", "pr-review", form({ flags: { all: true, "no-handoff": true } }), null,
    { name: "review all", task: "/pr-review --all --no-handoff" }],
  ["review rejects a bare number", "pr-review", form({ target: "1459" }), "PR: use RP_25#1459 or a PR link", null],
  ["review a PR", "pr-review", form({ target: "RP_25#1459" }), null,
    { name: "review RP_25#1459", folder: "/dev", task: "/pr-review RP_25#1459" }],
  ["review a link", "pr-review", form({ target: "https://github.com/ripplepoint/RP_25_Backend/pull/1824" }), null,
    { name: "review RP_25_Backend#1824", task: "/pr-review https://github.com/ripplepoint/RP_25_Backend/pull/1824" }],
  ["resolve needs a PR or a sweep", "pr-resolve", form({}), "Give a PR, or pick --repo or --all", null],
  ["resolve a PR with flags", "pr-resolve", form({ target: "RP_25#1459", flags: { merge: true, "no-handoff": true } }), null,
    { name: "resolve RP_25#1459", task: "/pr-resolve RP_25#1459 --merge --no-handoff" }],
  ["resolve sweep keeps option order", "pr-resolve", form({ flags: { repo: ["portal", "rp25"] } }), null,
    { name: "resolve portal,rp25", task: "/pr-resolve --repo=rp25,portal" }],
  ["resolve all", "pr-resolve", form({ flags: { all: true } }), null, { name: "resolve all", task: "/pr-resolve --all" }],
  ["config needs a task", "herdr-config", form({ model: "sonnet" }), "What to make or change is needed", null],
  ["config new and mod clash", "herdr-config", form({ target: "x", flags: { new: "a", mod: "b" } }), "Pick --new or --mod, not both", null],
  ["config bad mod name", "herdr-config", form({ target: "x", flags: { new: "My Mod" } }), "--new: lowercase letters, digits and dashes", null],
  ["config new mod, one line", "herdr-config", form({ model: "sonnet", target: "a button\nthat spawns", flags: { new: "spawn", "no-reload": true } }), null,
    { name: "mod spawn", folder: "/app", task: "/herdr-config --new spawn --no-reload a button that spawns",
      argv: ["claude", "--model", "sonnet", "--permission-mode", "auto"] }],
  ["unknown mode refused", "pr-review", form({ target: "RP_25#1", mode: "bypassPermissions" }), "Pick a permission mode", null],
];
for (const [title, id, f, err, want] of cases) {
  const job = jobOf(id);
  assert.equal(problem(job, f), err, title);
  if (want) {
    const got = spawnSpec(job, f, env);
    for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${title}: ${k}`);
  }
}
console.log(`ok ${cases.length} cases`);
